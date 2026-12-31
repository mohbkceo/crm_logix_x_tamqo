import { createHash, randomUUID } from "node:crypto";
import { withOrganization } from "../../core/tenancy/context.js";
import { MetaEvent, MetaSecret, MetaWorkspace } from "../../models/meta.js";
import { Order } from "../../models/index.js";
import { decryptCredentials } from "../delivery/credentials.js";

// Meta accepts server events up to seven days old; keep a margin for retries.
export const SEND_WINDOW_MS = 6.5 * 86400000;
export const MATCHING_RETENTION_MS = 30 * 86400000;
const LOCK_MS = 60000;
const MAX_ATTEMPTS = 8;
export const DEFAULT_GRAPH_VERSION = process.env.META_GRAPH_VERSION || "v27.0";

export const sha256 = (value) =>
  createHash("sha256").update(String(value)).digest("hex");
const hashed = (value) => {
  const clean = String(value || "").trim().toLowerCase();
  return clean ? sha256(clean) : undefined;
};

// Meta normalization: digits with country code, no "+" or leading zeros.
export function metaPhone(normalizedPhone) {
  const digits = String(normalizedPhone || "").replace(/\D/g, "");
  return /^213[5-7]\d{8}$/.test(digits) ? digits : "";
}
const FBP = /^fb\.1\.\d{10,13}\.\d{1,30}$/;
const FBC = /^fb\.1\.\d{10,13}\.[\w-]{1,500}$/;

// Matching keys captured at intake, with consent only. Raw names and phone
// numbers are never stored in the conversion snapshot, only their hashes.
export function matchingFromIntake({ consent, phone, name, client = {}, fbp, fbc }) {
  if (!consent) return undefined;
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  const ph = metaPhone(phone);
  return {
    ph: ph ? sha256(ph) : undefined,
    fn: hashed(parts[0]),
    ln: parts.length > 1 ? hashed(parts.slice(1).join(" ")) : undefined,
    country: sha256("dz"),
    clientIp: /^[\d.:a-f]{3,45}$/i.test(client.ip || "") ? client.ip : undefined,
    userAgent: typeof client.userAgent === "string" ? client.userAgent.slice(0, 500) : undefined,
    fbp: FBP.test(fbp || "") ? fbp : undefined,
    fbc: FBC.test(fbc || "") ? fbc : undefined,
  };
}

export const eventIdFor = (order, eventName) =>
  `logix-erp:${order._id}:${eventName.toLowerCase()}`;

function userData(order) {
  const m = order.acquisition?.matching || {};
  const data = { external_id: [sha256(`logix-erp:${order._id}`)] };
  if (m.ph) data.ph = [m.ph];
  if (m.fn) data.fn = [m.fn];
  if (m.ln) data.ln = [m.ln];
  if (m.country) data.country = [m.country];
  if (m.clientIp) data.client_ip_address = m.clientIp;
  if (m.userAgent) data.client_user_agent = m.userAgent;
  if (m.fbp) data.fbp = m.fbp;
  if (m.fbc) data.fbc = m.fbc;
  return data;
}

// The immutable server event. Purchase is a commitment made over the phone,
// so it uses Meta's phone_call action source. Delivery and return outcomes
// are produced by the ERP itself (system_generated). What the customer did on
// an external website (submission, online payment) is a website event when
// the page and browser are known, as Meta requires both for that source.
const WEBSITE_MILESTONES = ["SUBMITTED", "PAYMENT_VERIFIED"];
export function buildEvent(order, eventName, occurredAt, milestone) {
  const onWebsite = WEBSITE_MILESTONES.includes(milestone);
  const pageAddress = onWebsite && order.acquisition?.matching?.userAgent && order.acquisition?.attribution?.eventSourceUrl;
  const value = order.confirmation?.verifiedValue ?? order.totalOrderValue;
  const contentIds = [...new Set((order.acquisition?.productKeys || []).filter(Boolean))];
  return {
    event_name: eventName,
    event_time: Math.floor(new Date(occurredAt).getTime() / 1000),
    event_id: eventIdFor(order, eventName),
    action_source: onWebsite
      ? pageAddress ? "website" : "system_generated"
      : eventName === "Purchase" || eventName === "OrderConfirmed" ? "phone_call" : "system_generated",
    ...(pageAddress ? { event_source_url: pageAddress } : {}),
    user_data: userData(order),
    custom_data: {
      currency: order.confirmation?.currency || order.acquisition?.currency || "DZD",
      value,
      order_id: order.orderNumber,
      content_type: "product",
      ...(contentIds.length ? { content_ids: contentIds } : {}),
      num_items: (order.items || []).reduce((sum, item) => sum + item.quantity, 0),
    },
  };
}

// Queues the events configured for a milestone. Called inside the business
// transaction that records the milestone, so the obligation commits with it.
// Orders without landing-page acquisition (manual, imported, historical)
// never produce events here.
export async function enqueueMilestone(order, milestone, occurredAt, session) {
  const acquisition = order.acquisition;
  if (!["LANDING_PAGE", "EXTERNAL_CHECKOUT"].includes(acquisition?.channel)) return [];
  const rules = (acquisition.tracking?.rules || []).filter(
    (rule) => rule.milestone === milestone && rule.enabled,
  );
  const created = [];
  for (const rule of rules) {
    const base = {
      eventId: eventIdFor(order, rule.eventName),
      eventName: rule.eventName,
      trigger: milestone,
      orderId: order._id,
      orderNumber: order.orderNumber,
      business: acquisition.business,
      landingPageId: acquisition.landingPageId,
      landingPageName: acquisition.landingPageName,
      profileId: acquisition.tracking?.profileId,
      datasetId: acquisition.tracking?.datasetId,
      occurredAt,
    };
    let suppressedReason = null;
    if (!acquisition.consent) suppressedReason = "NO_MARKETING_CONSENT";
    else if (!base.datasetId || !base.profileId) suppressedReason = "NO_TRACKING_DESTINATION";
    const doc = suppressedReason
      ? { ...base, state: "SUPPRESSED", suppressedReason }
      : { ...base, payload: buildEvent(order, rule.eventName, occurredAt, milestone) };
    // $setOnInsert keeps the first logical event; a repeat is a no-op.
    const result = await MetaEvent.updateOne(
      { eventId: base.eventId },
      { $setOnInsert: doc },
      { upsert: true, session },
    );
    if (result.upsertedCount) created.push(base.eventId);
  }
  return created;
}

async function profileFor(event) {
  const workspace = await MetaWorkspace.findOne({ "profiles._id": event.profileId }).lean();
  return workspace?.profiles.find((p) => String(p._id) === String(event.profileId));
}
export async function profileToken(profileId) {
  const secret = await MetaSecret.findOne({ _id: String(profileId), kind: "CAPI_TOKEN" }).lean();
  return secret ? decryptCredentials(secret.encrypted).token : null;
}

const sanitize = (text) =>
  String(text || "")
    .replace(/access_token=[^&\s"]+/gi, "access_token=[redacted]")
    .replace(/EAA[A-Za-z0-9]{10,}/g, "[redacted]")
    .slice(0, 500);

// Posts one or more events to the dataset. Never logs the token.
export async function postEvents({ datasetId, token, graphVersion, data, testEventCode }) {
  const url = `https://graph.facebook.com/${graphVersion || DEFAULT_GRAPH_VERSION}/${datasetId}/events`;
  const body = new URLSearchParams({
    data: JSON.stringify(data),
    access_token: token,
    ...(testEventCode ? { test_event_code: testEventCode } : {}),
  });
  let response, payload;
  try {
    response = await fetch(url, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(10000),
      redirect: "error",
    });
    payload = await response.json().catch(() => ({}));
  } catch (error) {
    return { ok: false, transient: true, status: 0, error: sanitize(error?.name === "TimeoutError" ? "Meta request timed out" : "Meta could not be reached") };
  }
  if (!response.ok || payload?.error) {
    const e = payload?.error || {};
    const transient = response.status === 429 || response.status >= 500 || e.is_transient === true;
    return {
      ok: false,
      transient,
      status: response.status,
      error: sanitize(e.message || `Meta returned HTTP ${response.status}`),
      code: Number.isFinite(e.code) ? e.code : undefined,
      subcode: Number.isFinite(e.error_subcode) ? e.error_subcode : undefined,
      fbtraceId: typeof e.fbtrace_id === "string" ? e.fbtrace_id : undefined,
    };
  }
  return {
    ok: true,
    status: response.status,
    eventsReceived: Number(payload.events_received),
    fbtraceId: typeof payload.fbtrace_id === "string" ? payload.fbtrace_id : undefined,
  };
}

// Stores the Conversions API health of a profile (never a token).
export async function recordCapiHealth(profileId, health) {
  const value = { checkedAt: new Date(), ...health };
  for (const k of Object.keys(value)) if (value[k] === undefined) delete value[k];
  await MetaWorkspace.updateOne(
    { "profiles._id": profileId },
    { $set: { "profiles.$.health": value } },
  ).catch(() => {});
  return value;
}

const backoff = (attempts) =>
  new Date(Date.now() + Math.min(3600000, 30000 * 2 ** Math.max(0, attempts - 1)));

export async function claimEvent(now = new Date()) {
  return MetaEvent.findOneAndUpdate(
    {
      $or: [
        { state: "PENDING", nextAttemptAt: { $lte: now } },
        { state: "PROCESSING", lockedUntil: { $lte: now } },
      ],
    },
    {
      $set: { state: "PROCESSING", lockToken: randomUUID(), lockedUntil: new Date(+now + LOCK_MS), lastAttemptAt: now },
      $inc: { attempts: 1 },
    },
    { sort: { nextAttemptAt: 1 }, new: true },
  );
}

const fenced = (event) => ({ _id: event._id, lockToken: event.lockToken, state: "PROCESSING" });
async function finish(event, $set) {
  return MetaEvent.updateOne(fenced(event), { $set, $unset: { lockToken: 1, lockedUntil: 1 } });
}

export async function deliverEvent(event, { post = postEvents } = {}) {
  if (Date.now() - new Date(event.occurredAt).getTime() > SEND_WINDOW_MS)
    return finish(event, { state: "SUPPRESSED", suppressedReason: "OLDER_THAN_META_WINDOW" });
  const profile = await profileFor(event);
  if (!profile || profile.disabled || !profile.serverEnabled)
    return finish(event, {
      state: "PENDING",
      nextAttemptAt: backoff(event.attempts),
      lastError: "Server tracking is disabled for this profile. The event waits until it is enabled.",
    });
  // Destination frozen at intake. A profile now pointing elsewhere is not
  // allowed to reroute this order's events.
  if (String(profile.pixelId) !== String(event.datasetId))
    return finish(event, { state: "SUPPRESSED", suppressedReason: "DESTINATION_CHANGED" });
  const token = await profileToken(profile._id).catch(() => null);
  if (!token)
    return finish(event, {
      state: "PENDING",
      nextAttemptAt: backoff(event.attempts),
      lastError: "No Conversions API token is configured for this profile.",
    });
  const testEventCode = profile.mode === "TEST" ? profile.testEventCode || undefined : undefined;
  if (profile.mode === "TEST" && !testEventCode)
    return finish(event, {
      state: "PENDING",
      nextAttemptAt: backoff(event.attempts),
      lastError: "Profile is in test mode without a Test Event Code.",
    });
  const result = await post({
    datasetId: event.datasetId,
    token,
    graphVersion: profile.graphVersion,
    data: [event.payload],
    testEventCode,
  });
  // Real delivery outcome is the Conversions API health of the profile.
  if (result.ok || !result.transient)
    await recordCapiHealth(profile._id, result.ok && result.eventsReceived === 1
      ? { status: "OK", error: "", method: "DELIVERY" }
      : { status: "ERROR", error: result.error || "Meta did not report the event as received.", code: result.code, subcode: result.subcode, fbtraceId: result.fbtraceId, method: "DELIVERY" });
  if (result.ok && result.eventsReceived === 1)
    return finish(event, {
      state: "ACCEPTED",
      acceptedAt: new Date(),
      lastHttpStatus: result.status,
      lastError: "",
      testEventCode,
      response: { eventsReceived: result.eventsReceived, fbtraceId: result.fbtraceId },
    });
  const failed = !result.ok && (!result.transient || event.attempts >= MAX_ATTEMPTS);
  return finish(event, {
    state: result.ok || failed ? "FAILED" : "PENDING",
    nextAttemptAt: backoff(event.attempts),
    lastHttpStatus: result.status,
    lastError: result.ok ? "Meta did not report the event as received." : result.error,
  });
}

export async function runMetaBatch({ limit = 10 } = {}) {
  let processed = 0;
  for (; processed < limit; processed++) {
    const event = await claimEvent(new Date());
    if (!event) break;
    // Delivered inside the organization that owns the event: the dataset
    // and token come from that organization's frozen tracking profile.
    await withOrganization(event.organizationId, () => deliverEvent(event));
  }
  // Data retention: customer matching keys are removed after the window.
  await Order.updateMany(
    { "acquisition.matchingExpiresAt": { $lte: new Date() } },
    { $unset: { "acquisition.matching": 1, "acquisition.matchingExpiresAt": 1 } },
  );
  return processed;
}

// Administrator retry of a failed event (never of an accepted one).
export async function retryEvent(id) {
  return MetaEvent.findOneAndUpdate(
    { _id: id, state: "FAILED" },
    { $set: { state: "PENDING", nextAttemptAt: new Date(), attempts: 0, lastError: "" } },
    { new: true },
  );
}
