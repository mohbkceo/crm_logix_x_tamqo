import { Order, OrderEvent } from "../models/index.js";
import { User, audit } from "../models/security.js";
import {
  P,
  can,
  orderBusinesses,
  requireBusinesses,
  BUSINESS_SCOPE,
} from "../authorization.js";
import { assert } from "../errors.js";
import {
  CONTACT_OUTCOMES,
  PENDING_CONFIRMATION,
} from "../../../shared/confirmation.js";
import { transaction, transition, productionTracking } from "./orderService.js";
import { enqueueMilestone } from "./meta/metaEvents.js";

// The single authoritative confirmation workflow for automated orders. The
// Orders (auto) page and Telegram both call these functions with the acting
// employee; permissions, business access and the order revision are checked
// here, never by the caller alone.
const actorOf = (user) => ({ userId: user._id, name: user.name });

export function autoOrderScope(user) {
  assert(can(user, P.autoOrders.view), "Automated order access denied", 403);
  return { ...BUSINESS_SCOPE(user), "acquisition.channel": "LANDING_PAGE" };
}

async function load(user, id, session) {
  const order = await Order.findById(id).session(session);
  assert(order && order.acquisition?.channel === "LANDING_PAGE" && order.confirmation, "Automated order not found", 404);
  assert(!order.deletedAt, "This order was deleted.", 409);
  requireBusinesses(user, orderBusinesses(order));
  return order;
}
const checkRevision = (order, revision) =>
  assert(revision === undefined || revision === order.revision,
    "This order changed. Reload before saving.", 409);
const pending = (order) =>
  assert(PENDING_CONFIRMATION.includes(order.confirmation.status) && order.confirmationHold,
    "This order already has a final confirmation outcome.", 409);

function record(order, status, actor, via, extra = {}) {
  const c = order.confirmation;
  c.status = status;
  c.history.push({ status, at: new Date(), actor, via, ...extra });
}

async function log(order, type, actor, via, message, session, data = {}) {
  await OrderEvent.create(
    [{ orderId: order._id, kind: "CONFIRMATION", type, actor, source: via === "TELEGRAM" ? "TELEGRAM" : "INTERNAL", message, data }],
    { session },
  );
  await audit(actor, type, "Order", order._id, order.businessType, { via, ...data }, session);
}

// No answer, callback, unreachable and wrong number: contact outcomes only.
// They never touch Order.status, production, courier, payments or Meta.
export async function recordContactOutcome(user, id, { status, note = "", callbackAt, revision }, via = "CRM") {
  assert(CONTACT_OUTCOMES.includes(status), "Choose a contact outcome.", 400);
  assert(can(user, P.autoOrders.outcome), "Contact outcome permission required", 403);
  const actor = actorOf(user);
  return transaction(async (session) => {
    const order = await load(user, id, session);
    checkRevision(order, revision);
    pending(order);
    const when = status === "CALLBACK" && callbackAt ? new Date(callbackAt) : undefined;
    assert(!when || (!Number.isNaN(+when) && +when > Date.now() - 60000), "Choose a future callback time.", 400);
    record(order, status, actor, via, { note, ...(when ? { callbackAt: when } : {}) });
    order.confirmation.attempts += 1;
    order.confirmation.lastContactAt = new Date();
    order.confirmation.callbackAt = when;
    order.lastUpdatedBy = actor;
    order.revision++;
    await order.save({ session });
    await log(order, `CONFIRMATION_${status}`, actor, via, `Contact outcome: ${status.replace(/_/g, " ").toLowerCase()}`, session, { note });
    return order;
  });
}

// Cancellation or duplicate before confirmation. The order stays on hold so
// it never enters the operational queue, and no Purchase is produced.
export async function closeUnconfirmed(user, id, { status, note = "", duplicateOf, revision }, via = "CRM") {
  assert(["CANCELLED", "DUPLICATE"].includes(status), "Choose cancel or duplicate.", 400);
  assert(can(user, P.autoOrders.confirm), "Confirmation permission required", 403);
  const actor = actorOf(user);
  return transaction(async (session) => {
    const order = await load(user, id, session);
    checkRevision(order, revision);
    pending(order);
    let original;
    if (status === "DUPLICATE" && duplicateOf) {
      original = await Order.findOne({ $or: [{ orderNumber: String(duplicateOf).trim() }, ...(/^[a-f\d]{24}$/i.test(duplicateOf) ? [{ _id: duplicateOf }] : [])] }).session(session);
      assert(original && !original._id.equals(order._id), "Original order not found.", 404);
      requireBusinesses(user, orderBusinesses(original));
      order.confirmation.duplicateOf = original._id;
      order.confirmation.duplicateOfNumber = original.orderNumber;
    }
    record(order, status, actor, via, { note });
    order.confirmation.closedAt = new Date();
    order.lastUpdatedBy = actor;
    order.revision++;
    await order.save({ session });
    await transition(order._id, "CANCELLED", actor, session, { confirmation: true });
    await log(order, `CONFIRMATION_${status}`, actor, via,
      status === "DUPLICATE" ? `Marked duplicate${original ? ` of ${original.orderNumber}` : ""}` : "Cancelled before confirmation",
      session, { note, duplicateOf: original?.orderNumber });
    return Order.findById(order._id).session(session);
  });
}

// "I contacted the customer by phone and the customer confirmed this order."
// Atomically: confirmation evidence, commercial CONFIRMED status, release
// to the operational Orders section, production initialization and the
// Purchase obligation. Repeated or concurrent calls return the first result
// (the transaction retries on write conflicts and sees CONFIRMED).
export async function confirmByPhone(user, id, { attested, note = "", revision }, via = "CRM") {
  assert(attested === true, "Confirm that you reached the customer by phone and the customer confirmed the order.", 400);
  assert(can(user, P.autoOrders.confirm), "Confirmation permission required", 403);
  const actor = actorOf(user);
  return transaction(async (session) => {
    const order = await load(user, id, session);
    if (order.confirmation.status === "CONFIRMED")
      return { order, alreadyConfirmed: true };
    checkRevision(order, revision);
    pending(order);
    assert(order.status === "NEW", `This order is ${order.status} and cannot be confirmed.`, 409);
    const now = new Date();
    record(order, "CONFIRMED", actor, via, { note });
    Object.assign(order.confirmation, {
      method: "PHONE",
      confirmedAt: now,
      confirmedBy: actor,
      confirmedVia: via,
      note,
      verifiedValue: order.totalOrderValue,
      currency: order.confirmation.currency || "DZD",
      closedAt: now,
      lastContactAt: now,
      attempts: order.confirmation.attempts + 1,
    });
    order.confirmationHold = false;
    // Same production initialization as a manually created order.
    if (!order.tracking) {
      const tracking = productionTracking(order.items);
      if (tracking) order.tracking = tracking;
    }
    order.lastUpdatedBy = actor;
    order.revision++;
    await order.save({ session });
    const confirmed = await transition(order._id, "CONFIRMED", actor, session, { confirmation: true });
    const events = await enqueueMilestone(confirmed, "PHONE_CONFIRMED", now, session);
    await log(confirmed, "CONFIRMATION_CONFIRMED", actor, via, "Confirmed by telephone", session, { note, metaEvents: events });
    return { order: confirmed, alreadyConfirmed: false };
  });
}

export async function assignConfirmation(user, id, { assigneeId, revision }) {
  assert(can(user, P.autoOrders.assign), "Assignment permission required", 403);
  const actor = actorOf(user);
  return transaction(async (session) => {
    const order = await load(user, id, session);
    checkRevision(order, revision);
    let assignee = null;
    if (assigneeId) {
      const target = await User.findById(assigneeId).session(session);
      assert(target && target.status !== "DISABLED", "Employee not found.", 404);
      assert(can(target, P.autoOrders.outcome) || can(target, P.autoOrders.confirm),
        "This employee cannot work on automated orders.", 409);
      assert(orderBusinesses(order).every((b) => target.role === "SUPER_ADMIN" || target.businessAccess?.includes(b)),
        "This employee has no access to this business.", 409);
      assignee = { userId: target._id, name: target.name };
    }
    order.confirmation.assignee = assignee || undefined;
    order.confirmation.assignedAt = assignee ? new Date() : undefined;
    order.lastUpdatedBy = actor;
    order.revision++;
    await order.save({ session });
    await log(order, "CONFIRMATION_ASSIGNED", actor, "CRM",
      assignee ? `Assigned to ${assignee.name}` : "Assignment removed", session);
    return order;
  });
}

// Best effort: keep Telegram messages for this order current.
export async function refreshTelegram(orderId) {
  try {
    const [{ activeClient }, { loadOrder, refreshOrderMessages }] = await Promise.all([
      import("./notifications/telegram/telegramSettings.js"),
      import("./notifications/telegram/telegramOrderActions.js"),
    ]);
    const { client } = await activeClient();
    if (!client) return;
    const { order, shipment } = await loadOrder(orderId);
    if (order) await refreshOrderMessages(client, order, shipment);
  } catch {
    /* Telegram is optional and never blocks confirmation. */
  }
}
