import { Order, OrderEvent, Shipment } from "../../../models/index.js";
import { AppError } from "../../../errors.js";
import { round } from "../../../domain/order.js";
import { cancelOrder, refundOrder, transaction, transition } from "../../../services/orderService.js";
import { releaseOrderCreated } from "../../../services/notifications/notificationOutboxService.js";
import { enqueueMilestone } from "../../../services/meta/metaEvents.js";
import { publishEvent } from "../../events/service.js";
import { sameMoney } from "../../../services/intake/intakePricing.js";
import { createIntakeOrder, invalidRequest, prepareIntake, requireLiveIntake } from "../../../services/intake/intakeService.js";
import { MetaWorkspace } from "../../../models/meta.js";
import { honoredQuote } from "./quoteToken.js";

// Orders paid on an external website. Payment, order status, delivery and
// subscription activation are four independent facts: each request changes
// only what it reports, and every step can be repeated safely.
const conflict = (message, code = "INVALID_TRANSITION", extra) => Object.assign(new AppError(message, 409, code), extra);
const actorOf = (ctx) => ({ name: `Website · ${ctx.page.name}`.slice(0, 120) });
export const externalKey = (page, externalOrderId) => `${page._id}:ext:${externalOrderId}`;
const missing = (path, message, field = path.split(".")[0]) => ({ field, code: "required", message, path });

export const findExternalOrder = (page, { externalOrderId, reference }) =>
  Order.findOne({
    ...(externalOrderId ? { "acquisition.intakeKey": externalKey(page, externalOrderId) } : { orderNumber: reference }),
    "acquisition.landingPageId": page._id,
    deletedAt: { $exists: false },
  }).lean();

// Checks and prices a paid order. Writes nothing.
export async function preparePaidOrder(ctx, body) {
  if (!body.payment) throw invalidRequest([missing("payment", "Send the verified payment.")]);
  if (["PENDING", "FAILED"].includes(body.payment.status))
    throw conflict("Only an order paid and verified by the payment provider is recorded.", "PAYMENT_NOT_VERIFIED");
  if (body.payment.status !== "PAID") throw new AppError("Send this order as PAID before reporting a refund.", 404, "ORDER_NOT_FOUND");
  const problems = [
    !body.items && missing("items", "Send the ordered products.", "product"),
    !body.customer && missing("customer", "Send the customer.", "name"),
    body.payment.amount === undefined && missing("payment.amount", "Send the amount received."),
  ].filter(Boolean);
  if (body.payment.currency && body.payment.currency !== ctx.currency)
    problems.push({ field: "payment", code: "currency", message: `This page uses ${ctx.currency}.`, path: "payment.currency" });
  if (problems.length) throw invalidRequest(problems);
  const honored = body.quote ? honoredQuote(body.quote, { pageId: ctx.page._id, body }) : null;
  const prepared = await prepareIntake(ctx.found, body, { intent: "PAID", honored });
  const { plan } = prepared;
  if (!sameMoney(body.payment.amount, plan.total))
    throw conflict(`The customer paid ${body.payment.amount} but the calculated total is ${plan.total}.`, "PAYMENT_MISMATCH", {
      quote: { items: plan.itemsTotal, shipping: plan.shippingKnown ? plan.shippingFee : null, total: plan.total },
    });
  return { ...prepared, honored };
}

export async function syncOrder(ctx, body) {
  const { page, found } = ctx;
  let order = await findExternalOrder(page, body);
  let created = false;
  if (!order) {
    if (body.status === "CANCELLED") throw new AppError("This order was never recorded, so there is nothing to cancel.", 404, "ORDER_NOT_FOUND");
    // Pausing refuses new orders. Existing ones can still be updated.
    requireLiveIntake(found);
    const { honored } = await preparePaidOrder(ctx, body);
    const { payment } = body;
    const result = await createIntakeOrder(found, body, null, {
      intent: "PAID", prepared: true, honored,
      key: externalKey(page, body.externalOrderId),
      fingerprintOf: itemsPrint(body.items),
      externalOrder: {
        id: body.externalOrderId, paymentStatus: "PAID", paymentMethod: payment.method, paymentReference: payment.reference,
        paidAt: payment.paidAt ? new Date(payment.paidAt) : new Date(), lastSyncAt: new Date(),
      },
      onCreated: (doc, session) =>
        OrderEvent.create([{
          orderId: doc._id, kind: "PAYMENT", type: "EXTERNAL_PAYMENT_VERIFIED", source: "LANDING_PAGE", actor: actorOf(ctx),
          message: `Online payment of ${doc.payment.amountPaidOnline} ${ctx.currency} verified by the website`,
          data: { method: payment.method, reference: payment.reference, externalOrderId: body.externalOrderId },
        }], { session }),
    });
    ({ order, created } = result);
    await releaseOrderCreated(order._id);
  } else if (body.items && JSON.stringify(itemsPrint(body.items)) !== JSON.stringify(itemsPrintOf(order)))
    throw conflict("This external order was already recorded with different products.", "EXTERNAL_ORDER_CHANGED");
  await applyLifecycle(ctx, order._id, body);
  order = await Order.findByIdAndUpdate(order._id, { $set: { "acquisition.externalOrder.lastSyncAt": new Date() } }, { new: true, timestamps: false }).lean();
  await MetaWorkspace.updateOne({ "pages._id": page._id }, { $set: { "pages.$.health.lastSyncAt": new Date() } });
  return { order, created };
}
const itemsPrint = (items) => items.map((i) => [i.key, i.quantity]).sort((a, b) => a[0].localeCompare(b[0]));
const itemsPrintOf = (order) => itemsPrint(order.items.map((item, i) => ({ key: order.acquisition.productKeys[i], quantity: item.quantity })));

async function applyLifecycle(ctx, orderId, { payment, status, fulfillment }) {
  const actor = actorOf(ctx);
  const load = () => Order.findById(orderId).lean();
  let order = await load();
  const known = order.acquisition.externalOrder?.paymentStatus;
  if (payment) {
    if (["PENDING", "FAILED"].includes(payment.status)) throw conflict("This order is already recorded as paid. Report a refund instead.");
    if (payment.status === "PAID" && known !== "PAID") throw conflict("This order was refunded and cannot become paid again.");
    if (["PARTIALLY_REFUNDED", "REFUNDED"].includes(payment.status)) {
      const received = order.payment.amountPaidOnline;
      const target = payment.status === "REFUNDED" ? received : payment.refundedAmount;
      if (target === undefined) throw invalidRequest([missing("payment.refundedAmount", "Send the total refunded so far.")]);
      const already = order.refundedAmount || 0;
      if (target > received) throw conflict(`The refund cannot exceed the ${received} received.`);
      if (target < already) throw conflict(`${already} was already refunded.`);
      if (!sameMoney(target, already))
        await refundOrder(orderId, {
          amount: round(target - already), allocation: "WHOLE", revision: order.revision,
          note: `Refund reported by the website${payment.reference ? ` (${payment.reference})` : ""}`,
        }, actor);
      await Order.updateOne({ _id: orderId }, { $set: { "acquisition.externalOrder.paymentStatus": sameMoney(target, received) ? "REFUNDED" : "PARTIALLY_REFUNDED" } });
      order = await load();
    }
  }
  if (status === "CANCELLED" && order.status !== "CANCELLED") {
    try {
      await cancelOrder(orderId, actor);
    } catch (error) {
      if (error instanceof AppError) throw conflict(error.message);
      throw error;
    }
    await Order.updateOne({ _id: orderId }, { $set: { "acquisition.externalOrder.cancelledAt": new Date() } });
    order = await load();
  }
  if (fulfillment?.status === "DELIVERED" && order.status !== "DELIVERED") {
    if (order.requiresShipping !== false) throw conflict("The delivery of a shipped order is reported by the courier.");
    if (!["CONFIRMED", "PREPARING"].includes(order.status)) throw conflict(`This order is ${order.status} and cannot be delivered.`);
    if (await Shipment.exists({ orderId })) throw conflict("The delivery of a shipped order is reported by the courier.");
    await transition(orderId, "DELIVERED", actor);
    await Order.updateOne({ _id: orderId }, { $set: { "acquisition.externalOrder.deliveredAt": fulfillment.at ? new Date(fulfillment.at) : new Date() } });
  }
}

// Activation of a subscription on the website. Never inferred from a payment
// or a page event, and never changes them.
export async function activateSubscription(ctx, body) {
  const found = await findExternalOrder(ctx.page, body);
  if (!found) throw new AppError("No order of this page has this identifier.", 404, "ORDER_NOT_FOUND");
  const actor = actorOf(ctx);
  return transaction(async (session) => {
    const order = await Order.findById(found._id).session(session);
    if (!order.items.some((i) => i.type === "PLAN")) throw conflict("This order has no subscription.");
    if (order.acquisition.subscription?.activatedAt) return { order: order.toObject(), created: false };
    if (order.confirmationHold) throw conflict("This order is not confirmed by phone yet.");
    if (["CANCELLED", "RETURNING", "RETURNED"].includes(order.status)) throw conflict(`This order is ${order.status}.`);
    const at = body.activatedAt ? new Date(body.activatedAt) : new Date();
    order.acquisition.subscription = { reference: body.subscriptionId, activatedAt: at, expiresAt: body.expiresAt ? new Date(body.expiresAt) : undefined };
    // The legacy workspace records Tamqo activations on the order itself.
    if (order.items.some((i) => i.business === "TAMQO") && !order.tamqoActivatedAt) order.tamqoActivatedAt = at;
    order.revision++;
    await order.save({ session });
    await OrderEvent.create([{ orderId: order._id, kind: "ACTIVATED", type: "SUBSCRIPTION_ACTIVATED", source: "LANDING_PAGE", actor, message: "Subscription activated on the website" }], { session });
    await enqueueMilestone(order, "SUBSCRIPTION_ACTIVATED", at, session);
    await publishEvent("subscription.activated", { orderId: order._id }, session);
    return { order: order.toObject(), created: true };
  });
}
