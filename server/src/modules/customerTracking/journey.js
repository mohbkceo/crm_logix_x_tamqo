import { CUSTOMER_STAGES } from "../../../../shared/customerTracking.js";

// Interprets an order's recorded ERP state as a customer journey. Pure: it
// reads existing records and writes nothing. A stage carries a time only
// when the ERP recorded one; a stage that was skipped or never recorded has
// none, and production is left out when it was never recorded on an order
// that is already past it.

const PHYSICAL = ["RECEIVED", "CONFIRMED", "PREPARING", "READY", "SHIPPED", "OUT_FOR_DELIVERY", "DELIVERED"];
const CUSTOM = ["RECEIVED", "CONFIRMED", "PREPARING", "PRODUCTION", "READY", "SHIPPED", "OUT_FOR_DELIVERY", "DELIVERED"];
const SUBSCRIPTION = ["RECEIVED", "CONFIRMED", "PREPARING", "ACTIVE"];
const SERVICE = ["RECEIVED", "CONFIRMED", "PREPARING", "COMPLETED"];
const SHIPPING_STAGES = ["PRODUCTION", "READY", "SHIPPED", "OUT_FOR_DELIVERY", "DELIVERED"];
const COURIER_STATUSES = ["READY_TO_SHIP", "SHIPPED", "OUT_FOR_DELIVERY", "FAILED_DELIVERY", "RETURNING", "RETURNED"];

const STATUS_STAGE = {
  NEW: "RECEIVED",
  CONFIRMED: "CONFIRMED",
  PREPARING: "PREPARING",
  READY_TO_SHIP: "READY",
  SHIPPED: "SHIPPED",
  OUT_FOR_DELIVERY: "OUT_FOR_DELIVERY",
  FAILED_DELIVERY: "OUT_FOR_DELIVERY",
  DELIVERED: "DELIVERED",
};
const EXCEPTIONS = ["FAILED_DELIVERY", "RETURNING", "RETURNED", "CANCELLED"];
const rank = (stage) => CUSTOMER_STAGES.indexOf(stage);
const time = (value) => {
  const at = value ? new Date(value) : null;
  return at && Number.isFinite(+at) ? at : null;
};
const latest = (values) => values.reduce((max, v) => (v && (!max || v > max) ? v : max), null);

// Index of a stage in a journey, or of the last one before it.
function position(stages, stage) {
  const exact = stages.indexOf(stage);
  if (exact >= 0) return exact;
  let found = 0;
  stages.forEach((s, i) => {
    if (rank(s) <= rank(stage)) found = i;
  });
  return found;
}

// Stages of a configurable workflow, by the standardized milestone of each.
// The internal stage names are never shown to the customer.
export function workflowStages(definition, { ships, produces }) {
  const mapped = [];
  const keyOf = new Map();
  let inProgress = 0;
  for (const s of definition?.stages || []) {
    let key = null;
    if (s.milestone === "NEW") key = "RECEIVED";
    else if (s.milestone === "CONFIRMED") key = "CONFIRMED";
    else if (s.milestone === "PAYMENT_VERIFIED") key = "PAYMENT";
    else if (s.milestone === "IN_PROGRESS") {
      inProgress++;
      key = s.legacyStage === "AT_PRODUCTION" || (inProgress > 1 && produces) ? "PRODUCTION" : "PREPARING";
    } else if (s.milestone === "AWAITING_APPROVAL") key = "REVIEW";
    else if (s.milestone === "READY") key = "READY";
    else if (s.milestone === "SHIPPED") key = "SHIPPED";
    else if (s.milestone === "DELIVERED") key = "DELIVERED";
    else if (s.milestone === "ACTIVATED") key = "ACTIVE";
    else if (s.milestone === "COMPLETED") key = "COMPLETED";
    if (!key) continue;
    // Work that never ships has no workshop, parcel or truck.
    if (!ships && SHIPPING_STAGES.includes(key)) key = key === "DELIVERED" ? "COMPLETED" : "PREPARING";
    keyOf.set(s.key, key);
    if (!mapped.includes(key)) mapped.push(key);
  }
  if (ships && mapped.includes("SHIPPED") && !mapped.includes("OUT_FOR_DELIVERY")) mapped.push("OUT_FOR_DELIVERY");
  mapped.sort((a, b) => rank(a) - rank(b));
  return { stages: mapped, keyOf };
}

export function buildJourney(order, { shipment = null, events = [], workflow = null } = {}) {
  const items = order.items || [];
  const status = order.status;
  const history = order.statusHistory || [];
  const exception = EXCEPTIONS.includes(status) ? status : null;
  const handedToCourier =
    Boolean(shipment?.tracking) || COURIER_STATUSES.includes(status) || history.some((h) => COURIER_STATUSES.includes(h.status));
  const plansOnly = items.length > 0 && items.every((i) => i.type === "PLAN");
  // Legacy subscription orders carry an address but usually no parcel: they
  // are shown as shipped only when a courier really has one.
  const ships = order.requiresShipping !== false && (!plansOnly || handedToCourier);
  const produces = items.some((i) => i.requiresProduction) || Boolean(order.tracking);

  const times = new Map([["RECEIVED", time(order.createdAt)]]);
  const record = (stage, at) => {
    const value = time(at);
    if (stage && value) times.set(stage, latest([times.get(stage), value]));
  };
  for (const h of history) if (h.status !== "NEW") record(STATUS_STAGE[h.status], h.at);

  let stages, kind, current;
  const usable = workflow && order.workflow?.workflowId ? workflowStages(workflow, { ships, produces }) : null;
  if (usable?.stages.length > 1) {
    ({ stages } = usable);
    kind = ships ? (produces ? "CUSTOM" : "PHYSICAL") : stages.includes("ACTIVE") ? "SUBSCRIPTION" : "SERVICE";
    for (const h of order.workflow.history || []) if (h.to !== "cancelled") record(usable.keyOf.get(h.to), h.at);
    // A cancelled order left its workflow: its last stage is in the history.
    const at = usable.keyOf.has(order.workflow.stage)
      ? order.workflow.stage
      : [...(order.workflow.history || [])].reverse().find((h) => usable.keyOf.has(h.from))?.from;
    current = position(stages, usable.keyOf.get(at) || "RECEIVED");
  } else if (!ships) {
    kind = plansOnly ? "SUBSCRIPTION" : "SERVICE";
    stages = kind === "SUBSCRIPTION" ? SUBSCRIPTION : SERVICE;
    current = 0;
  } else {
    const stage = order.tracking?.stage;
    const recorded =
      ["AT_PRODUCTION", "READY_TO_SHIP"].includes(stage) || events.some((e) => e.newStage === "AT_PRODUCTION");
    const ahead = rank(STATUS_STAGE[status] || "READY") < rank("READY") && stage && stage !== "LEGACY_UNINITIALIZED";
    kind = recorded || ahead ? "CUSTOM" : "PHYSICAL";
    stages = kind === "CUSTOM" ? CUSTOM : PHYSICAL;
    for (const e of events) if (e.newStage === "AT_PRODUCTION" && e.previousStage !== "AT_PRODUCTION") record("PRODUCTION", e.at);
    current = 0;
    // Every Logix order opens its production file at creation, so only a
    // stage the team moved it to counts as progress.
    if (stage === "AT_PRODUCTION") {
      record("PRODUCTION", times.get("PRODUCTION") ? null : order.tracking.stageEnteredAt);
      current = position(stages, "PRODUCTION");
    } else if (stage === "READY_TO_SHIP") current = position(stages, "READY");
  }

  // The commercial status and the production stage describe the same order:
  // the further of the two is where it is.
  const reachedStatus = exception
    ? latestStatusStage(history, status)
    : STATUS_STAGE[status];
  if (reachedStatus && (ships || reachedStatus !== "DELIVERED"))
    current = Math.max(current, position(stages, reachedStatus));
  if (!ships) {
    if (kind === "SUBSCRIPTION" && stages.includes("ACTIVE") && order.tamqoActivatedAt) {
      record("ACTIVE", order.tamqoActivatedAt);
      current = Math.max(current, stages.indexOf("ACTIVE"));
    } else if (status === "DELIVERED" && !usable) {
      // A subscription marked delivered but not activated is still being set
      // up; a service marked delivered is completed.
      const target = kind === "SUBSCRIPTION" ? "PREPARING" : stages.at(-1);
      if (target !== "PREPARING") record(target, times.get("DELIVERED"));
      current = Math.max(current, position(stages, target));
    }
  }

  const exceptionAt = exception ? time([...history].reverse().find((h) => h.status === exception)?.at) : null;
  // A cancelled or returned journey shows only what really happened, then
  // its own ending.
  const ended = exception && exception !== "FAILED_DELIVERY";
  const shown = ended ? stages.slice(0, current + 1) : stages;
  const steps = shown.map((key, i) => ({
    key,
    state: i < current || ended ? "done" : i === current ? "current" : "upcoming",
    at: i <= current ? times.get(key) || null : null,
  }));
  if (ended) steps.push({ key: exception === "CANCELLED" ? "CANCELLED" : "RETURN", state: "current", at: exceptionAt });

  const complete = !exception && current === stages.length - 1;
  return {
    kind,
    ships,
    steps,
    currentIndex: ended ? steps.length - 1 : current,
    stage: stages[current],
    exception,
    complete,
    lastUpdateAt: latest([...steps.map((s) => s.at), exceptionAt]),
    // The courier's own state was read at this time.
    carrierCheckedAt:
      ships && shipment?.tracking && shipment.syncStatus === "SYNCED" && rank(stages[current]) >= rank("READY")
        ? time(shipment.lastSyncedAt)
        : null,
    // Customer assistance comes first: no promotion on these pages.
    sensitive: Boolean(exception || order.tracking?.blockingIssues > 0 || shipment?.uncertain),
  };
}

// The furthest normal stage recorded before an interruption.
function latestStatusStage(history, status) {
  let best = status === "FAILED_DELIVERY" ? "OUT_FOR_DELIVERY" : null;
  for (const h of history) {
    const stage = STATUS_STAGE[h.status];
    if (stage && h.status !== "DELIVERED" && (!best || rank(stage) > rank(best))) best = stage;
  }
  return best;
}
