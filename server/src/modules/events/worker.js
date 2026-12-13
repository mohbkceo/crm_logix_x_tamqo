import axios from "axios";
import { createHmac } from "node:crypto";
import { lookup } from "node:dns/promises";
import net from "node:net";
import { DomainEvent, Automation, AutomationRun } from "./model.js";
import { withOrganization } from "../../core/tenancy/context.js";
import { Order, OrderEvent } from "../../models/index.js";
import { User } from "../../models/security.js";
import { decryptCredentials } from "../../services/delivery/credentials.js";
import { enqueueMilestone } from "../../services/meta/metaEvents.js";
import { activeClient } from "../../services/notifications/telegram/telegramSettings.js";
import { config } from "../../config.js";

const LOCK_MS = 2 * 60000;
const MAX_ATTEMPTS = 6;
const backoff = (attempts) => new Date(Date.now() + Math.min(3600000, 30000 * 2 ** attempts));

// Claims across organizations (the claim itself is the only unscoped step);
// each event is then processed inside the organization that owns it.
export async function claimEvent(now = new Date()) {
  return DomainEvent.findOneAndUpdate(
    {
      $or: [
        { status: "PENDING", nextAttemptAt: { $lte: now } },
        { status: "PROCESSING", lockedUntil: { $lte: now } },
      ],
    },
    { $set: { status: "PROCESSING", lockedUntil: new Date(+now + LOCK_MS) }, $inc: { attempts: 1 } },
    { sort: { nextAttemptAt: 1 }, new: true },
  );
}

export async function runEventBatch({ limit = 20, actions = ACTIONS } = {}) {
  let processed = 0;
  for (; processed < limit; processed++) {
    const event = await claimEvent();
    if (!event) break;
    await withOrganization(event.organizationId, () => processEvent(event, actions));
  }
  return processed;
}

export async function processEvent(event, actions = ACTIONS) {
  const fence = { _id: event._id, status: "PROCESSING", attempts: event.attempts };
  try {
    const order = event.orderId ? await Order.findById(event.orderId).lean() : null;
    const context = { event: { type: event.type, ...event.data }, order };
    const automations = await Automation.find({ trigger: event.type, active: true }).lean();
    let failed = null;
    for (const automation of automations) {
      if (!automation.conditions.every((c) => matches(context, c))) continue;
      for (const [index, action] of automation.actions.entries()) {
        const key = `${event._id}:${automation._id}:${index}`;
        // Executed actions are never repeated after a retry or restart.
        if (await AutomationRun.exists({ key, status: { $in: ["DONE", "SKIPPED"] } })) continue;
        try {
          const detail = await actions[action.type](action.config || {}, { event, order, automation });
          await AutomationRun.updateOne(
            { key },
            { $set: { automationId: automation._id, eventId: event._id, action: action.type, status: detail === "SKIPPED" ? "SKIPPED" : "DONE", detail: String(detail || "").slice(0, 500) } },
            { upsert: true },
          );
        } catch (error) {
          failed = error;
          await AutomationRun.updateOne(
            { key },
            { $set: { automationId: automation._id, eventId: event._id, action: action.type, status: "FAILED", detail: safeError(error) } },
            { upsert: true },
          );
          await Automation.updateOne({ _id: automation._id }, { $inc: { failures: 1 }, $set: { lastError: safeError(error), lastRunAt: new Date() } });
          break;
        }
      }
      if (!failed) await Automation.updateOne({ _id: automation._id }, { $inc: { runs: 1 }, $set: { lastRunAt: new Date() } });
    }
    if (failed) throw failed;
    await DomainEvent.updateOne(fence, {
      $set: { status: "DONE", processedAt: new Date(), expiresAt: new Date(Date.now() + 30 * 86400000) },
      $unset: { lockedUntil: 1, lastError: 1 },
    });
  } catch (error) {
    const final = event.attempts >= MAX_ATTEMPTS;
    await DomainEvent.updateOne(fence, {
      $set: { status: final ? "FAILED" : "PENDING", nextAttemptAt: backoff(event.attempts), lastError: safeError(error) },
      $unset: { lockedUntil: 1 },
    });
  }
}

const safeError = (error) => String(error?.publicMessage || error?.message || "Action failed").slice(0, 300);

// Conditions read the event and its order through dotted paths
// (e.g. "order.acquisition.channel", "event.milestone").
export function matches(context, { field, operator, value }) {
  const actual = field.split(".").reduce((o, k) => (o == null ? undefined : o[k]), context);
  switch (operator) {
    case "eq": return actual === value;
    case "neq": return actual !== value;
    case "in": return Array.isArray(value) && value.includes(actual);
    case "nin": return Array.isArray(value) && !value.includes(actual);
    case "exists": return value === false ? actual == null : actual != null;
    case "gt": return Number(actual) > Number(value);
    case "gte": return Number(actual) >= Number(value);
    case "lt": return Number(actual) < Number(value);
    case "lte": return Number(actual) <= Number(value);
    default: return false;
  }
}

// Outbound webhook target guard: HTTPS to a public address only (plain HTTP
// to loopback is allowed outside production for local receivers and tests).
export async function assertPublicTarget(rawUrl) {
  const url = new URL(rawUrl);
  const loopbackDev = !config.production && url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname);
  if (loopbackDev) return url;
  if (url.protocol !== "https:") throw Object.assign(new Error("Webhook URLs must use HTTPS."), { publicMessage: "Webhook URLs must use HTTPS." });
  const addresses = net.isIP(url.hostname) ? [{ address: url.hostname }] : await lookup(url.hostname, { all: true });
  if (addresses.some(({ address }) => privateAddress(address)))
    throw Object.assign(new Error("Private network target"), { publicMessage: "Webhook URLs must resolve to a public address." });
  return url;
}
function privateAddress(ip) {
  if (net.isIPv6(ip)) return ip === "::1" || /^f[cd]/i.test(ip) || /^fe80/i.test(ip) || ip.startsWith("::ffff:") && privateAddress(ip.slice(7));
  const [a, b] = ip.split(".").map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

const orderPayload = (order) =>
  order && {
    id: String(order._id),
    orderNumber: order.orderNumber,
    status: order.status,
    fulfillmentStatus: order.fulfillmentStatus,
    total: order.totalOrderValue,
    brands: order.brandCodes,
    workflowStage: order.workflow?.stage,
  };

// Predefined, validated actions. No user-supplied code is ever executed.
export const ACTIONS = {
  async WEBHOOK(cfg, { event, order, automation }) {
    const url = await assertPublicTarget(cfg.url);
    const body = JSON.stringify({ id: String(event._id), type: event.type, occurredAt: event.occurredAt, data: event.data, order: orderPayload(order) });
    const secret = cfg.encryptedSecret ? decryptCredentials(cfg.encryptedSecret).secret : "";
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
    const response = await axios.post(url.toString(), body, {
      headers: {
        "Content-Type": "application/json",
        "X-Event-Id": String(event._id),
        "X-Event-Type": event.type,
        "X-Signature": `t=${timestamp},v1=${signature}`,
        "X-Automation-Id": String(automation._id),
      },
      timeout: 10000,
      maxRedirects: 0,
      validateStatus: () => true,
    });
    if (response.status < 200 || response.status >= 300)
      throw Object.assign(new Error(`Webhook returned HTTP ${response.status}`), { publicMessage: `Webhook returned HTTP ${response.status}` });
    return `HTTP ${response.status}`;
  },
  async TELEGRAM_MESSAGE(cfg, { event, order }) {
    const { setting, client } = await activeClient();
    if (!client) return "SKIPPED";
    const destination = setting.destinations?.find((d) => String(d._id) === String(cfg.destinationId) && d.enabled !== false);
    if (!destination) return "SKIPPED";
    const text = String(cfg.text || "{event} {orderNumber}")
      .replaceAll("{event}", event.type)
      .replaceAll("{orderNumber}", order?.orderNumber || "")
      .replaceAll("{status}", order?.status || "")
      .slice(0, 3500);
    await client.sendMessage({ chatId: destination.chatId, threadId: destination.messageThreadId ?? undefined, text });
    return "sent";
  },
  // Uses the dataset frozen on the order at acquisition time.
  async META_CONVERSION(cfg, { order }) {
    if (!order?.acquisition?.tracking?.datasetId) return "SKIPPED";
    await enqueueMilestone(order, cfg.milestone || "CONFIRMED", new Date());
    return "queued";
  },
  async ASSIGN_MEMBER(cfg, { order }) {
    if (!order?.workflow) return "SKIPPED";
    const user = await User.findById(cfg.userId).select("name").lean();
    if (!user) return "SKIPPED";
    await Order.updateOne(
      { _id: order._id, "workflow.assignee.userId": { $exists: false } },
      { $set: { "workflow.assignee": { userId: user._id, name: user.name } } },
    );
    return "assigned";
  },
  async ORDER_NOTE(cfg, { event, order }) {
    if (!order) return "SKIPPED";
    await OrderEvent.updateOne(
      { orderId: order._id, type: "AUTOMATION_NOTE", "data.eventId": String(event._id) },
      { $setOnInsert: { kind: "INTEGRATION", message: String(cfg.text || "").slice(0, 1000), source: "AUTOMATION", data: { eventId: String(event._id) } } },
      { upsert: true },
    );
    return "noted";
  },
};
