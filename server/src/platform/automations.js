import mongoose from "mongoose";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { assert } from "../errors.js";
import { owned, Organization, store } from "./store.js";
import { id, name } from "./catalog.js";
import {
  encryptCredentials,
  decryptCredentials,
} from "../services/delivery/credentials.js";
import { channelTypes } from "../../../shared/platform.js";
const ref = mongoose.Schema.Types.ObjectId;
const Connection = owned(
  "Connection",
  {
    name: String,
    secret: { type: String, select: false },
    provider: String,
    verifiedAt: Date,
  },
  [{ name: 1 }],
);
const Rule = owned(
  "Rule",
  { connectionId: ref, trigger: String, source: String, action: String },
  [{ connectionId: 1, trigger: 1, source: 1 }],
);
export const Job = owned(
  "Job",
  {
    eventId: ref,
    connectionId: ref,
    resourceId: ref,
    type: String,
    status: String,
    lease: String,
    until: Date,
    attempts: Number,
  },
  [{ eventId: 1, connectionId: 1 }],
);
export async function enqueue(ctx, event) {
  if (!ctx.enabled.includes("automations")) return;
  const rules = await ctx.db.list(Rule, {
    trigger: event.type,
    $or: [{ source: "all" }, { source: event.source || "manual" }],
  });
  const seen = new Set();
  for (const rule of rules) {
    const key = String(rule.connectionId);
    if (seen.has(key)) continue;
    seen.add(key);
    await ctx.db.create(Job, {
      eventId: event._id,
      connectionId: rule.connectionId,
      resourceId: event.resourceId,
      type: event.type,
      status: "pending",
      until: new Date(),
      attempts: 0,
    });
  }
}
async function telegram(secret, method, payload = {}) {
  const { token, chat } = decryptCredentials(secret);
  const res = await fetch(
    "https://api.telegram.org/bot" + token + "/" + method,
    {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        method === "getMe" ? {} : { chat_id: chat, ...payload },
      ),
    },
  );
  const data = await res.json();
  return {
    ok: res.ok && data.ok,
    retry: data.error_code === 429,
    delay: data.parameters?.retry_after,
  };
}
export function automationRoutes(route) {
  route("get", "/connections", "channels", ({ db }) => db.list(Connection));
  route("post", "/connections", "settings", async ({ db, log }, body) => {
    const data = z
      .object({
        name,
        token: z.string().regex(/^\d{5,15}:[\w-]{20,100}$/),
        chat: z.string().regex(/^-?\d{1,22}$/),
      })
      .strict()
      .parse(body);
    const doc = await db.create(Connection, {
      name: data.name,
      provider: "telegram",
      secret: encryptCredentials({ token: data.token, chat: data.chat }),
    });
    await log("connection.created", doc._id);
    return { _id: doc._id, name: doc.name };
  });
  route(
    "post",
    "/connections/:connection/test",
    "settings",
    async ({ db, log }, _, params) => {
      const doc = await db
        .one(Connection, { _id: id.parse(params.connection) })
        .select("+secret");
      assert(doc, "Connection not found", 404);
      const result = await telegram(doc.secret, "getMe").catch(() => null);
      assert(result?.ok, "Token verification failed", 400);
      doc.verifiedAt = new Date();
      await doc.save();
      await log("connection.verified", doc._id);
      return { verifiedAt: doc.verifiedAt };
    },
  );
  route("get", "/jobs", "settings", ({ db }) => db.list(Job).limit(100));
  route("get", "/rules", "settings", ({ db }) => db.list(Rule));
  route("post", "/rules", "settings", async ({ module, db, log }, body) => {
    module("automations");
    const data = z
      .object({
        connectionId: id,
        trigger: z.enum([
          "order.created",
          "order.confirmed",
          "order.cancelled",
          "order.refunded",
          "payment.received",
          "workflow.stage.changed",
          "fulfillment.completed",
          "subscription.activated",
          "subscription.expired",
        ]),
        source: z.enum(["all", ...channelTypes]),
        action: z.literal("telegram"),
      })
      .strict()
      .parse(body);
    await db.get(Connection, data.connectionId, {
      verifiedAt: { $exists: true },
    });
    const rule = await db.create(Rule, data);
    await log("automation.created", rule._id);
    return rule;
  });
}
// A lost response after sendMessage cannot safely be retried. Only expired
// pre-send claims and explicit rate-limit rejections are replayable.
export async function runJob(organizationId, send = telegram) {
  const org = await Organization.findOne({
    _id: organizationId,
    legacy: { $ne: true },
    status: "active",
    modules: "automations",
    entitlements: "automations",
  });
  if (!org) return;
  const db = store(org._id);
  const now = new Date(),
    lease = randomUUID();
  const base = { organizationId: org._id, until: { $lte: now } };
  await Job.updateMany({ ...base, status: "sending" }, { status: "review" });
  const job = await Job.findOneAndUpdate(
    { ...base, status: { $in: ["pending", "claimed"] } },
    { $set: { lease, until: new Date(Date.now() + 60000), status: "claimed" } },
    { new: true },
  );
  if (!job) return;
  const filter = { _id: job._id, organizationId: org._id, lease };
  const connection = await db
    .one(Connection, { _id: job.connectionId, verifiedAt: { $exists: true } })
    .select("+secret");
  if (!connection) {
    await Job.updateOne(filter, { status: "failed" });
    return;
  }
  if (
    !(
      await Job.updateOne(
        { ...filter, status: "claimed" },
        { $set: { status: "sending" }, $inc: { attempts: 1 } },
      )
    ).modifiedCount
  )
    return;
  let outcome = { status: "review" };
  try {
    const result = await send(connection.secret, "sendMessage", {
      text: job.type + " · " + job.resourceId,
    });
    if (result.ok) outcome = { status: "sent" };
    else if (result.retry && job.attempts < 4)
      outcome = {
        status: "pending",
        until: new Date(Date.now() + 1000 * Math.max(30, result.delay || 60)),
      };
    else outcome = { status: "failed" };
  } catch {
    /* Never log bot URLs or replay an uncertain send. */
  }
  await Job.updateOne(filter, outcome);
  return outcome.status;
}
export function startJobs(expireSubscriptions) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      for await (const org of Organization.find({
        legacy: { $ne: true },
        status: "active",
        modules: { $in: ["automations", "subscriptions"] },
      })
        .select("_id modules")
        .cursor()) {
        if (org.modules.includes("subscriptions"))
          await expireSubscriptions(org._id);
        if (org.modules.includes("automations")) await runJob(org._id);
      }
    } catch {
      console.error("Platform automation poll failed");
    } finally {
      running = false;
    }
  }, 5000);
  timer.unref();
  return () => clearInterval(timer);
}
