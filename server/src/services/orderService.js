import mongoose from "mongoose";
import { COURIER_STAGES } from '../../../shared/tracking.js';
import { DeliveryAgency, DeliveryRate } from "../models/delivery.js";
import { audit } from "../models/security.js";
import {
  Order,
  OrderEvent,
  Customer,
  Counter,
  OrderSource,
  Wilaya,
  Shipment,
  Expense,
} from "../models/index.js";
import {
  orderInput,
  normalizePhone,
  round,
  calculateFinancials,
  canTransition,
  canProviderTransition,
} from "../domain/order.js";
import { assert } from "../errors.js";
import { resolveCatalogItem } from "./catalogService.js";
import { ensureReturnExpense, reverseReturnExpense } from "./delivery/deliveryFinancialService.js";
import { providerFor } from "./delivery/deliveryProviderFactory.js";
import { abexOrderSnapshot } from "./delivery/abexMapper.js";
import { mapOrderToPackage, sanitizeProviderData } from "./delivery/deliveryMapper.js";
import { enqueueOrderCreated, enqueueAutoOrderReceived } from "./notifications/notificationOutboxService.js";
import { enqueueMilestone } from "./meta/metaEvents.js";
import { z } from "zod";
import { Organization, Brand } from "../core/tenancy/models.js";
import { currentIsLegacy, activeOrganizationId } from "../core/tenancy/context.js";
import { itemSnapshot } from "./catalogService.js";
import { workflowForItems, initialWorkflowState } from "../modules/workflows/service.js";
import { publishEvent } from "../modules/events/service.js";
export const transaction = (fn) => mongoose.connection.transaction(fn);
// Organizations other than the legacy workspace: the order starts on the
// configurable workflow covering its items, with a fulfillment status.
async function generalizedOrderState(items, actor, session) {
  if (currentIsLegacy()) return {};
  const workflow = await workflowForItems(items, session);
  return {
    fulfillmentStatus: "UNFULFILLED",
    ...(workflow ? { workflow: initialWorkflowState(workflow, typeof actor === "object" ? actor : undefined) } : {}),
  };
}
export async function allocateOrderNumber() {
  // Allocate outside order transactions so rolled-back numbers are never reused.
  const year = new Date().getUTCFullYear();
  const counter = await Counter.findOneAndUpdate(
    { _id: `orders-${year}` },
    { $inc: { value: 1 } },
    { upsert: true, new: true },
  );
  return `ORD-${year}-${String(counter.value).padStart(6, "0")}`;
}
// Location and delivery are always required in the legacy workspace and
// whenever an item ships elsewhere.
const shippingInput = z.object({ location: z.object({}).passthrough(), delivery: z.object({}).passthrough() });
export async function materialize(input, session, existing, { persistCustomer = true, noDelivery = false, subscriptionShipping } = {}) {
  const legacy = currentIsLegacy();
  const organization = legacy ? null : await Organization.findById(activeOrganizationId()).lean();
  const country = organization?.country || "DZ";
  const p = orderInput.parse(input),
    phone = normalizePhone(p.customer.phoneA, country);
  const loadWilaya = async () => {
    shippingInput.parse(p);
    const found = await Wilaya.findById(p.location.wilayaId).session(session);
    assert(
      found &&
        (found.active ||
          String(existing?.location?.wilayaId) === p.location.wilayaId),
      "Select an active Wilaya.",
    );
    return found;
  };
  // `noDelivery`: an order of an external landing page without a parcel
  // (digital product, contact request, delivery arranged by the team).
  let wilaya = legacy && !noDelivery ? await loadWilaya() : null;
  const source = await (
    p.sourceId
      ? OrderSource.findById(p.sourceId)
      : OrderSource.findOne({ active: true, isDefault: true })
  ).session(session);
  assert(
    source && (source.active || String(existing?.source.id) === p.sourceId),
    "Select an active source.",
  );
  if (!legacy) {
    // Brands are validated against the organization; a brand deactivated
    // later remains valid on the orders that already use it.
    const codes = [...new Set(p.items.map((i) => i.business))];
    const brands = await Brand.find({ code: { $in: codes } }).session(session).lean();
    for (const code of codes) {
      const brand = brands.find((b) => b.code === code);
      assert(brand && (brand.active || existing?.items.some((x) => x.business === code)), "Unknown business");
    }
  }
  const items = [];
  for (const [index, item] of p.items.entries()) {
    const old = existing?.items.find(
      (x) =>
        String(x.catalogItemId) === item.catalogItemId &&
        x.business === item.business,
    );
    const catalog = await resolveCatalogItem(
      item.business,
      item.catalogItemId,
      {
        session,
        allowInactive: Boolean(old),
      },
    );
    const price = item.unitPrice ?? old?.unitPrice ?? catalog.price;
    // Historical snapshot: later catalog changes never alter this order.
    const { legacy: legacyItem, ...snapshot } = itemSnapshot(item.business, catalog);
    // Only the trusted intake plan supplies per-line shipping. Never read it
    // from order input. Two offers can share a catalog subscription.
    if (snapshot.productType === "SUBSCRIPTION" && subscriptionShipping?.[index] !== undefined)
      snapshot.requiresShipping = subscriptionShipping[index];
    const kept = old ? pickSnapshot(old) : {};
    items.push({
      ...item,
      ...(legacyItem ? {} : { ...snapshot, ...kept }),
      type: legacyItem ? snapshot.type : kept.type ?? snapshot.type,
      name: old?.name ?? catalog.name,
      unitPrice: price,
      subtotal: round(price * item.quantity),
      durationDays: old?.durationDays ?? snapshot.durationDays,
      isRenewal: (legacyItem ? item.business === "TAMQO" : snapshot.type === "PLAN") && item.isRenewal,
      specifications: item.specifications ?? old?.specifications ?? '',
    });
  }
  const requiresShipping = !noDelivery && (legacy || items.some((i) => i.requiresShipping));
  if (!legacy && requiresShipping) wilaya = await loadWilaya();
  const customer = {
    ...p.customer,
    normalizedPhone: phone,
    normalizedPhoneB: p.customer.phoneB
      ? normalizePhone(p.customer.phoneB, country)
      : "",
  };
  const person = persistCustomer ? await Customer.findOneAndUpdate(
    { normalizedPhone: phone },
    { $set: customer },
    { upsert: true, new: true, session, runValidators: true },
  ) : await Customer.findOne({ normalizedPhone: phone }).session(session);
  if (!requiresShipping) {
    // Orders without a parcel do not need an address or courier.
    const deliveryCharged = p.deliveryCharged ?? 0;
    return {
      customerId: person?._id || existing?.customerId,
      customer,
      requiresShipping: false,
      location: undefined,
      delivery: undefined,
      source: sourceSnapshot(source, existing),
      items,
      note: p.note,
      ...calculateFinancials(items, deliveryCharged, p.payment, { legacy }),
    };
  }
  const agency = await (
    p.delivery.agencyId
      ? DeliveryAgency.findById(p.delivery.agencyId)
      : legacy
        ? DeliveryAgency.findOne({ code: "ABEX" })
        : DeliveryAgency.findOne({ active: true, businesses: { $all: [...new Set(items.map((i) => i.business))] } }).sort({ createdAt: 1 })
  ).session(session);
  assert(
    agency &&
      (agency.active ||
        String(existing?.delivery?.agencyId) === String(agency._id)),
    "Select an active delivery agency",
  );
  assert(
    items.every((i) => agency.businesses.includes(i.business)),
    "Delivery agency must serve every order business",
  );
  const rate = await DeliveryRate.findOne({
    agencyId: agency._id,
    wilayaId: wilaya._id,
    active: true,
  }).session(session);
  assert(
    p.deliveryCharged !== undefined || rate,
    "No active agency rate. Enter a delivery cost override.",
  );
  const deliveryCharged =
    p.deliveryCharged ??
    (p.delivery.type === "HOME" ? rate.homePrice : rate.deskPrice);
  const pickupOffice =
    p.delivery.type === "STOP_DESK" && agency.apiProvider === "ABEX";
  return {
    customerId: person?._id || existing?.customerId,
    customer,
    ...(legacy ? {} : { requiresShipping: true }),
    location: {
      ...p.location,
      wilayaName:
        existing && String(existing.location?.wilayaId) === p.location.wilayaId
          ? existing.location.wilayaName
          : wilaya.name,
      agencyId: wilaya.agencyId,
    },
    source: sourceSnapshot(source, existing),
    items,
    note: p.note,
    delivery: {
      ...p.delivery,
      // A pickup office only applies to an ABEX stop-desk order.
      pickupHubId:
        (pickupOffice && p.delivery.pickupHubId) || undefined,
      pickupHubName:
        (pickupOffice && p.delivery.pickupHubId && p.delivery.pickupHubName) ||
        undefined,
      agencyId: agency._id,
      agencyName:
        String(existing?.delivery?.agencyId) === String(agency._id)
          ? existing.delivery.agencyName
          : agency.name,
      charged: deliveryCharged,
    },
    ...calculateFinancials(items, deliveryCharged, p.payment, { legacy }),
  };
}
const sourceSnapshot = (source, existing) => ({
  id: source._id,
  name:
    existing && String(existing.source.id) === String(source._id)
      ? existing.source.name
      : source.name,
});
// Item fields captured when the item was first added to the order.
const SNAPSHOT_FIELDS = ["type", "productType", "sku", "unitCost", "requiresShipping", "requiresProduction"];
const pickSnapshot = (item) =>
  Object.fromEntries(SNAPSHOT_FIELDS.filter((k) => item[k] !== undefined && item[k] !== null).map((k) => [k, item[k]]));
// Legacy production engine: initialized for Logix product orders of the
// legacy workspace. Shared by manual creation and by telephone confirmation
// of an automated order. Other organizations use configurable workflows.
const legacyProductionItems = (items) => items.some((i) => i.business === "LOGIX" && i.type === "PRODUCT");
export const productionTracking = (items) =>
  currentIsLegacy() && legacyProductionItems(items)
    ? { stage: "PREPARING", stageEnteredAt: new Date(), initializedAt: new Date() }
    : undefined;
// `intake` (landing-page orders only) adds acquisition, confirmation and
// Shopify data and places the order on confirmation hold: no production
// stage, no courier parcel, no operational visibility until confirmed by phone.
// An order already paid on an external website (`intake.hold: false`) is
// commercially confirmed by the payment: it goes straight to the operational
// orders and never to the telephone confirmation queue.
export async function createOrder(input, actor = "admin", { notify = false, expectedImages = 0, intake = null, onCreated } = {}) {
  const orderNumber = await allocateOrderNumber();
  return transaction(async (session) => {
    const data = await materialize(input, session, undefined, { noDelivery: intake?.noDelivery, subscriptionShipping: intake?.subscriptionShipping });
    if (intake) intake.validate?.(data);
    const held = Boolean(intake) && intake.hold !== false;
    const paid = Boolean(intake) && !held;
    const now = new Date();
    const [order] = await Order.create(
      [
        {
          ...data,
          ...(intake ? { acquisition: intake.acquisition, shopify: intake.shopify } : {}),
          ...(held ? {
            confirmation: { status: "NEW", attempts: 0, currency: intake.currency || "DZD",
              ...(intake.assignee ? { assignee: intake.assignee, assignedAt: now } : {}),
              history: [{ status: "NEW", at: now, actor, via: "SYSTEM" }] },
            confirmationHold: true,
          } : productionTracking(data.items) ? {
            tracking: productionTracking(data.items),
          } : {}),
          ...(await generalizedOrderState(data.items, actor, session)),
          orderNumber,
          createdBy: typeof actor === "object" ? actor : undefined,
          lastUpdatedBy: typeof actor === "object" ? actor : undefined,
          originalData: data,
          status: paid ? "CONFIRMED" : "NEW",
          statusHistory: [{ status: "NEW", at: now, actor }, ...(paid ? [{ status: "CONFIRMED", at: now, actor }] : [])],
        },
      ],
      { session },
    );
    await OrderEvent.create(
      [
        {
          orderId: order._id,
          kind: "CREATED",
          type: paid ? "EXTERNAL_ORDER_RECEIVED" : intake ? "AUTO_ORDER_RECEIVED" : "ORDER_CREATED",
          actor,
          toStatus: order.status,
          source: intake ? "LANDING_PAGE" : "INTERNAL",
          message: paid
            ? `Order paid online, received from ${intake.acquisition.landingPageName}`
            : intake ? `Order received from ${intake.acquisition.landingPageName}` : "Order created",
        },
      ],
      { session },
    );
    await audit(
      actor,
      "ORDER_CREATED",
      "Order",
      order._id,
      order.businessType,
      {},
      session,
    );
    if (onCreated) await onCreated(order, session);
    // Manual CRM creation only (imports never pass notify). Committed atomically
    // with the order; delivery happens later in the notification worker.
    if (notify) await enqueueOrderCreated(order, session, { expectedImages });
    if (intake) await enqueueAutoOrderReceived(order, session);
    await publishEvent("order.created", { orderId: order._id, customerId: order.customerId, data: { source: intake ? "LANDING_PAGE" : "INTERNAL" } }, session);
    return order;
  });
}
// Shared by the CRM cancel route and Telegram actions: courier locks and
// provider-cancellation confirmation are always enforced.
export async function cancelOrder(id, actor, { providerCancellationConfirmed = false, expectedRevision } = {}) {
  return transaction(async (session) => {
    const shipment = await Shipment.findOne({ orderId: id }).session(session);
    assert(
      !shipment?.lockUntil || shipment.lockUntil < new Date(),
      "A courier request is in progress. Wait and reconcile before cancelling.",
      409,
    );
    assert(
      !shipment?.creationAttemptedAt || providerCancellationConfirmed,
      "Resolve cancellation with the provider and confirm it before cancelling this order.",
      409,
    );
    const order = await transition(id, "CANCELLED", actor, session, {expectedRevision});
    if (shipment?.creationAttemptedAt)
      await OrderEvent.create(
        [
          {
            orderId: order._id,
            kind: "SHIPMENT",
            type: "SHIPMENT_CANCELLATION_CONFIRMED",
            actor,
            message:
              "Admin confirmed the courier parcel was cancelled outside this workspace.",
          },
        ],
        { session },
      );
    return order;
  });
}
export const isEditableOrder = order => Boolean(order && !order.deletedAt && ["NEW", "CONFIRMED", "PREPARING", "READY_TO_SHIP",
    "SHIPPED", "OUT_FOR_DELIVERY", "FAILED_DELIVERY"].includes(order.status));
const editable = (order) => {
  assert(order, "Order not found", 404);
  assert(isEditableOrder(order),
    "This order can no longer be edited.", 409);
};
const parcelOptions = (order) => ({ confirmed: ["READY_TO_SHIP", "SHIPPED", "OUT_FOR_DELIVERY", "FAILED_DELIVERY"].includes(order.status) });
const sameParcel = (before, after, provider, parcelHubId) => {
  if (provider === "ABEX") {
    const previous = abexOrderSnapshot(before), next = abexOrderSnapshot(after);
    // The office the parcel was created for is recorded on the shipment when
    // the order itself carries none. Parcels created before offices were
    // recorded have nothing to compare, so the office alone is not a change.
    if (before.delivery.type === "STOP_DESK")
      previous.delivery[2] ||= String(parcelHubId || "").toLowerCase();
    if (!previous.delivery[2] || !next.delivery[2])
      previous.delivery[2] = next.delivery[2] = "";
    return JSON.stringify(previous) === JSON.stringify(next);
  }
  const snapshot = (order) => mapOrderToPackage(order, parcelOptions(order));
  return JSON.stringify(snapshot(before)) === JSON.stringify(snapshot(after));
};
const safeFailure = (error) => sanitizeProviderData(error instanceof Error ? error.message : "Courier synchronization failed");
async function syncFailure(id, shipment, actor, action, error) {
  const message = safeFailure(error);
  await transaction(async (session) => {
    await Shipment.updateOne({ _id: shipment._id }, { $set: { syncStatus: "ERROR", lastError: message, lockUntil: null } }, { session });
    await OrderEvent.create([{ orderId: id, kind: "SHIPMENT", type: action, actor,
      message: `Courier synchronization failed: ${message}` }], { session });
    await audit(actor, action, "Order", id, undefined, { error: message }, session);
  });
}
const shipmentBusy = (s) => !s?.lockUntil || s.lockUntil < new Date();
const moneyCents = (n) => Math.round(Number(n || 0) * 100);
async function reserveProviderAction(id, revision, shipment) {
  await transaction(async (session) => {
    const order = await Order.findById(id).session(session);
    assert(order && !order.deletedAt && order.revision === revision,
      "This order changed. Reload before synchronizing the courier.", 409);
    const reserved = await Shipment.findOneAndUpdate({ _id: shipment._id,
      $or: [{ lockUntil: null }, { lockUntil: { $lte: new Date() } }] },
      { $set: { lockUntil: new Date(Date.now() + 60000), syncStatus: "PENDING", lastError: "" } },
      { session, new: true });
    assert(reserved, "A courier request is in progress. Reload later.", 409);
    order.increment();
    await order.save({ session });
  });
}
export async function editOrder(id, input, actor = "admin") {
  const order = await Order.findById(id);
  editable(order);
  assert(input.revision === order.revision, "This order changed. Reload before saving.", 409);
  const shipment = await Shipment.findOne({ orderId: id });
  assert(shipmentBusy(shipment), "A courier request is in progress. Reload later.", 409);
  const preview = await materialize(input, null, order, { persistCustomer: false });
  assert(moneyCents(order.payment.amountCollected) <= moneyCents(preview.payment.amountToCollect),
    "Courier collection exceeds the edited balance.", 409);
  assert(moneyCents(order.refundedAmount) <= moneyCents(preview.payment.amountPaidOnline) + moneyCents(order.payment.amountCollected),
    "Edited payments cannot be less than the amount already refunded.", 409);
  for (const refund of order.refunds || [])
    for (const business of ["LOGIX", "TAMQO"])
      assert(!refund.allocations?.[business] || preview.items.some((item) => item.business === business),
        "An item business with allocated refunds cannot be removed.", 409);
  const oldAgency = shipment && await DeliveryAgency.findById(shipment.agencyId);
  const agencyChanged = Boolean(shipment && String(shipment.agencyId) !== String(preview.delivery.agencyId));
  const parcelChanged = Boolean(shipment && !sameParcel(order, { ...order.toObject(), ...preview }, shipment.provider, shipment.pickupHubId));
  const remote = Boolean(shipment && oldAgency?.integrationType === "API" && (shipment.creationAttemptedAt || shipment.tracking || shipment.providerAccepted));
  assert(shipment?.provider !== "ABEX" || !(agencyChanged || parcelChanged) ||
    (!shipment.uncertain && !shipment.pendingReadinessStateId),
    "Reconcile the pending ABEX operation before editing the parcel details.", 409);
  let providerAction = "LOCAL";
  if (agencyChanged) {
    if (remote && oldAgency?.capabilities?.deleteShipment) providerAction = "DELETE";
    else {
      assert(input.providerDeletionConfirmed === true,
        "Delete or cancel the old courier parcel first, then confirm provider deletion.", 409);
      providerAction = "MANUAL_DELETE_CONFIRMED";
    }
    const newAgency = await DeliveryAgency.findById(preview.delivery.agencyId);
    assert(newAgency?.integrationType === "MANUAL" || newAgency?.capabilities?.createShipment,
      "The new agency cannot create a shipment.", 409);
    if (newAgency?.integrationType === "API")
      assert(["NEW", "CONFIRMED", "PREPARING"].includes(order.status),
        "A new API shipment cannot be created in this delivery state.", 409);
  } else if (remote && parcelChanged) {
    if (oldAgency?.capabilities?.updateShipment) providerAction = "UPDATE";
    else {
      assert(input.providerUpdateConfirmed === true,
        "Update the courier parcel first, then confirm provider synchronization.", 409);
      providerAction = "MANUAL_UPDATE_CONFIRMED";
    }
  } else if (shipment && oldAgency?.integrationType === "MANUAL" && parcelChanged) {
    providerAction = "MANUAL_UPDATE";
  }
  if (providerAction === "UPDATE" || providerAction === "DELETE") {
    await reserveProviderAction(id, input.revision, shipment);
    try {
      const provider = await providerFor(oldAgency._id, providerAction === "UPDATE" ? "updateShipment" : "deleteShipment", shipment);
      const method = providerAction === "UPDATE" ? "updateShipment" : "deleteShipment";
      assert(typeof provider[method] === "function",
        `${oldAgency.name} has no documented ${method} integration. Confirm the change manually.`, 409);
      const result = await provider[method](shipment, providerAction === "UPDATE" ? mapOrderToPackage({ ...order.toObject(), ...preview }, parcelOptions(order)) : undefined);
      assert(result?.success === true, "Courier did not confirm parcel synchronization.", 502);
    } catch (error) {
      await syncFailure(id, shipment, actor, `SHIPMENT_${providerAction}_FAILED`, error);
      throw error;
    }
  }
  let saved;
  try {
    saved = await transaction(async (session) => {
      const current = await Order.findById(id).session(session);
      editable(current);
      assert(input.revision === current.revision, "This order changed. Reload before saving.", 409);
      const currentShipment = shipment && await Shipment.findById(shipment._id).session(session);
      assert(!shipment || currentShipment, "Shipment changed. Reload before saving.", 409);
      const data = await materialize(input, session, current);
      const collected = current.payment.amountCollected || 0;
      assert(moneyCents(collected) <= moneyCents(data.payment.amountToCollect), "Courier collection exceeds the edited balance.", 409);
      assert(moneyCents(current.refundedAmount) <= moneyCents(data.payment.amountPaidOnline) + moneyCents(collected),
        "Edited payments cannot be less than the amount already refunded.", 409);
      for (const refund of current.refunds || [])
        for (const business of ["LOGIX", "TAMQO"])
          assert(!refund.allocations?.[business] || data.items.some((item) => item.business === business),
            "An item business with allocated refunds cannot be removed.", 409);
      data.payment.amountCollected = collected;
      const before = current.toObject();
      Object.assign(current, data);
      if (currentIsLegacy() && !current.tracking && legacyProductionItems(data.items) && !legacyProductionItems(before.items)) {
        current.tracking = COURIER_STAGES.includes(current.status)
          ? { stage: 'LEGACY_UNINITIALIZED', courierOwned: true }
          : { stage: 'PREPARING', stageEnteredAt: new Date(), initializedAt: new Date() };
      }
      current.lastUpdatedBy = typeof actor === "object" ? actor : current.lastUpdatedBy;
      current.revision++;
      await current.save({ session });
      if (currentShipment) {
        if (agencyChanged) {
          const nextAgency = await DeliveryAgency.findById(data.delivery.agencyId).session(session);
          currentShipment.agencyId = nextAgency._id;
          currentShipment.agencyName = nextAgency.name;
          currentShipment.provider = nextAgency.integrationType === "MANUAL" ? "MANUAL" : nextAgency.apiProvider;
          currentShipment.status = current.status;
          currentShipment.tracking = undefined;
          currentShipment.trackingKey = undefined;
          currentShipment.providerStatus = undefined;
          currentShipment.providerSituationId = undefined;
          currentShipment.providerParcelId = undefined;
          currentShipment.providerWorkflowId = undefined;
          currentShipment.providerStateId = undefined;
          currentShipment.providerStatusMapped = undefined;
          currentShipment.pendingReadinessStateId = undefined;
          currentShipment.pendingReadinessAt = undefined;
          currentShipment.messageRetour = undefined;
          currentShipment.providerCreatedAt = undefined;
          currentShipment.providerUpdatedAt = undefined;
          currentShipment.creationAttemptedAt = undefined;
          currentShipment.providerAccepted = false;
          currentShipment.uncertain = false;
          currentShipment.lockUntil = null;
          currentShipment.sanitizedProviderData = undefined;
          currentShipment.syncStatus = nextAgency.integrationType === "MANUAL" ? "SYNCED" : "PENDING";
          currentShipment.lastError = "";
          currentShipment.lastSyncedAt = nextAgency.integrationType === "MANUAL" ? new Date() : undefined;
        } else if (providerAction !== "LOCAL") {
          currentShipment.syncStatus = "SYNCED";
          currentShipment.lastError = "";
          currentShipment.lastSyncedAt = new Date();
          currentShipment.lockUntil = null;
        }
        await currentShipment.save({ session });
      }
      await OrderEvent.create([{ orderId: id, kind: "EDITED", type: "ORDER_UPDATED", actor,
        message: "Order details updated", data: { before, after: data, providerAction } }], { session });
      if (shipment && providerAction !== "LOCAL")
        await OrderEvent.create([{ orderId: id, kind: "SHIPMENT", type: `SHIPMENT_${providerAction}`, actor,
          message: `Courier parcel synchronization: ${providerAction}`, data: {
            oldAgencyId: String(shipment.agencyId), newAgencyId: String(data.delivery.agencyId),
            ...(agencyChanged ? { previousParcel: {
              provider: shipment.provider, parcelId: shipment.providerParcelId, tracking: shipment.tracking,
            } } : {}),
          } }], { session });
      await audit(actor, "ORDER_UPDATED", "Order", id, current.businessType, { providerAction }, session);
      if (shipment && providerAction !== "LOCAL")
        await audit(actor, `SHIPMENT_${providerAction}`, "Order", id, current.businessType, {}, session);
      return current;
    });
  } catch (error) {
    if (providerAction === "UPDATE" || providerAction === "DELETE")
      await syncFailure(id, shipment, actor, "SHIPMENT_LOCAL_COMMIT_FAILED", error);
    throw error;
  }
  if (agencyChanged && (await DeliveryAgency.findById(saved.delivery.agencyId))?.integrationType === "API") {
    // Creation is a second provider operation after the old parcel was removed.
    const { deliveryService } = await import("./delivery/deliveryService.js");
    const result = await deliveryService.createAutomatically(saved, actor);
    saved = await Order.findById(id);
    return { ...saved.toObject(), shipmentSync: result.shipmentSync };
  }
  return saved;
}
export async function deleteOrder(id, input, actor = "admin") {
  const order = await Order.findById(id);
  assert(order, "Order not found", 404);
  assert(!order.deletedAt, "Order is already deleted.", 409);
  assert(input.revision === order.revision, "This order changed. Reload before deleting.", 409);
  const shipment = await Shipment.findOne({ orderId: id });
  let providerAction = "NONE";
  if (shipment) {
    assert(shipmentBusy(shipment), "A courier request is in progress. Reload later.", 409);
    const agency = await DeliveryAgency.findById(shipment.agencyId);
    if (agency?.integrationType === "API" && agency.capabilities?.deleteShipment) {
      providerAction = "DELETE";
      await reserveProviderAction(id, input.revision, shipment);
      try {
        const provider = await providerFor(agency._id, "deleteShipment", shipment);
        assert(typeof provider.deleteShipment === "function",
          `${agency.name} has no documented deleteShipment integration. Confirm deletion manually.`, 409);
        const result = await provider.deleteShipment(shipment);
        assert(result?.success === true, "Courier did not confirm parcel deletion.", 502);
      } catch (error) {
        await syncFailure(id, shipment, actor, "SHIPMENT_DELETE_FAILED", error);
        throw error;
      }
    } else {
      assert(input.providerDeletionConfirmed === true,
        shipment.provider === "ABEX"
          ? "Resolve the parcel in the ABEX portal and confirm before deleting the CRM order."
          : "Mark the parcel Supprimée at the delivery agency, then confirm provider deletion.", 409);
      providerAction = "MANUAL_DELETE_CONFIRMED";
    }
  }
  try {
    return await transaction(async (session) => {
      const current = await Order.findById(id).session(session);
      assert(current && !current.deletedAt, "Order is already deleted.", 409);
      assert(input.revision === current.revision, "This order changed. Reload before deleting.", 409);
      current.deletedAt = new Date();
      current.deletedBy = typeof actor === "object" ? actor : undefined;
      current.deleteReason = input.reason || "";
      current.lastUpdatedBy = typeof actor === "object" ? actor : current.lastUpdatedBy;
      current.revision++;
      await current.save({ session });
      await Expense.updateMany({ sourceOrderId: id, systemGenerated: true },
        { $set: { sourceOrderDeletedAt: current.deletedAt } }, { session });
      if (shipment) {
        const s = await Shipment.findById(shipment._id).session(session);
        assert(s, "Shipment changed. Reload before deleting.", 409);
        if (providerAction === "DELETE") {
          s.lockUntil = null;
          s.syncStatus = "SYNCED";
          s.lastError = "";
          s.lastSyncedAt = new Date();
          await s.save({ session });
        }
      }
      await OrderEvent.create([{ orderId: id, kind: "DELETED", type: "ORDER_DELETED", actor,
        message: input.reason ? `Order deleted: ${input.reason}` : "Order deleted from CRM",
        data: { providerAction, reason: input.reason || "" } }], { session });
      await audit(actor, "ORDER_DELETED", "Order", id, current.businessType,
        { providerAction, reason: input.reason || "" }, session);
      return current;
    });
  } catch (error) {
    if (providerAction === "DELETE") await syncFailure(id, shipment, actor, "SHIPMENT_LOCAL_COMMIT_FAILED", error);
    throw error;
  }
}
export async function refundOrder(id, input, actor = "admin") {
  const cents = (n) => Math.round(n * 100);
  assert(Number.isFinite(input.amount) && input.amount > 0 &&
    Math.abs(input.amount * 100 - cents(input.amount)) < 0.0001,
    "Refund amount must be positive with at most two decimal places.");
  return transaction(async (session) => {
    const order = await Order.findById(id).session(session);
    assert(order, "Order not found", 404);
    assert(!order.deletedAt, "Deleted orders cannot be refunded.", 409);
    assert(input.revision === order.revision, "This order changed. Reload before refunding.", 409);
    const paid = cents(order.payment.amountPaidOnline || 0) + cents(order.payment.amountCollected || 0);
    const previous = cents(order.refundedAmount || 0);
    const amount = cents(input.amount);
    assert(amount <= paid - previous, "Refund cannot exceed received money after previous refunds.", 409);
    const legacyOrder = ["LOGIX_ONLY", "TAMQO_ONLY", "PARTNERSHIP"].includes(order.businessType);
    let allocations, brandAllocations;
    if (legacyOrder) {
      const allocation = input.allocation || (order.businessType === "PARTNERSHIP" ? null : order.businessType.replace("_ONLY", ""));
      assert(["LOGIX", "TAMQO", "WHOLE"].includes(allocation), "Choose a refund allocation.");
      assert(allocation === "WHOLE" || order.items.some((i) => i.business === allocation),
        "Refund allocation must belong to this order.");
      const logixShare = order.productRevenue > 0 ? order.logixRevenue / order.productRevenue :
        order.items.filter((i) => i.business === "LOGIX").length / order.items.length;
      const logixCents = allocation === "LOGIX" ? amount : allocation === "TAMQO" ? 0 :
        Math.round(amount * logixShare);
      allocations = { LOGIX: (logixCents / 100), TAMQO: ((amount - logixCents) / 100) };
      brandAllocations = Object.entries(allocations).filter(([, v]) => v > 0).map(([brandCode, value]) => ({ brandCode, amount: value }));
    } else {
      const brands = order.brandCodes || [];
      const allocation = input.allocation || (brands.length === 1 ? brands[0] : null);
      assert(allocation === "WHOLE" || brands.includes(allocation), "Choose a refund allocation.");
      brandAllocations = splitCents(amount, allocation === "WHOLE" ? order.revenueAllocations : [{ brandCode: allocation, amount: 1 }]);
      allocations = { LOGIX: 0, TAMQO: 0 };
    }
    order.refunds.push({ amount: amount / 100, allocations, brandAllocations, note: input.note || "",
      createdAt: new Date(), createdBy: typeof actor === "object" ? actor : undefined });
    order.refundedAmount = (previous + amount) / 100;
    order.lastUpdatedBy = typeof actor === "object" ? actor : order.lastUpdatedBy;
    order.revision++;
    await order.save({ session });
    await OrderEvent.create([{ orderId: id, kind: "REFUND", type: "ORDER_REFUND", actor,
      message: `Refunded ${round(input.amount)} DA`,
      data: { amount: amount / 100, allocations, brandAllocations, note: input.note || "" } }], { session });
    await publishEvent("order.refunded", { orderId: order._id, data: { amount: amount / 100 } }, session);
    await audit(actor, "ORDER_REFUND", "Order", id, order.businessType,
      { amount: amount / 100, allocations, note: input.note || "" }, session);
    return order;
  });
}
// Splits an amount (in cents) proportionally to weights, exactly: the
// largest-remainder method assigns every cent once.
export function splitCents(totalCents, weights) {
  const valid = (weights || []).filter((w) => w.amount > 0);
  const sum = valid.reduce((s, w) => s + w.amount, 0);
  if (!valid.length || !sum) return [];
  const raw = valid.map((w) => ({ brandCode: w.brandCode, exact: (totalCents * w.amount) / sum }));
  const floors = raw.map((r) => ({ ...r, cents: Math.floor(r.exact) }));
  let left = totalCents - floors.reduce((s, r) => s + r.cents, 0);
  for (const r of [...floors].sort((a, b) => (b.exact - b.cents) - (a.exact - a.cents)))
    if (left-- > 0) r.cents++;
  return floors.filter((r) => r.cents > 0).map((r) => ({ brandCode: r.brandCode, amount: r.cents / 100 }));
}
export async function transition(id, to, actor = "admin", sessionOverride, { confirmation = false, expectedRevision } = {}) {
  const run = async (session) => {
    const order = await Order.findById(id).session(session);
    assert(order, "Order not found", 404);
    assert(!order.deletedAt, "Deleted orders cannot change status.", 409);
    assert(expectedRevision === undefined || order.revision === expectedRevision,"Order changed. Refresh before saving.",409);
    if (order.status === to) return order;
    // The generic CONFIRMED status never stands in for telephone
    // confirmation: held orders change only through Orders (auto).
    assert(!order.confirmationHold || confirmation,
      "This automated order awaits telephone confirmation. Use Orders (auto).", 409);
    assert(
      actor === "courier"
        ? canProviderTransition(order.status, to)
        : canTransition(order.status, to, order.businessType) ||
          // Nothing to prepare or ship: delivered as soon as it is provided.
          (order.requiresShipping === false && to === "DELIVERED" && ["CONFIRMED", "PREPARING"].includes(order.status)),
      `Cannot change ${order.status} to ${to}.`,
      409,
    );
    const from = order.status;
    if (typeof actor === "object") order.lastUpdatedBy = actor;
    await audit(
      actor,
      `ORDER_${to}`,
      "Order",
      order._id,
      order.businessType,
      {},
      session,
    );
    order.status = to;
    if (order.tracking && COURIER_STAGES.includes(to)) order.tracking.courierOwned = true;
    order.statusHistory.push({ status: to, at: new Date(), actor });
    // A cancelled order also leaves its configurable workflow.
    if (to === "CANCELLED" && order.workflow?.workflowId && order.workflow.stage !== "cancelled") {
      order.workflow.history.push({ from: order.workflow.stage, to: "cancelled", milestone: "CANCELLED", at: new Date(), actor: typeof actor === "object" ? actor : undefined });
      Object.assign(order.workflow, { stage: "cancelled", milestone: "CANCELLED", stageEnteredAt: new Date(), dueAt: undefined });
      order.fulfillmentStatus = "CANCELLED";
    }
    order.revision++;
    await order.save({ session });
    if (actor !== "courier") {
      if (["RETURNING", "RETURNED"].includes(to)) {
        const shipment = await Shipment.findOne({ orderId: id }).session(session);
        await ensureReturnExpense(order, { session, actor, tracking: shipment?.tracking, source: "INTERNAL" });
      } else if (to === "DELIVERED") {
        await reverseReturnExpense(order, { session, actor, source: "INTERNAL" });
      }
    }
    // Delivery and return are independent conversion milestones; they never
    // produce another Purchase.
    if (to === "DELIVERED" || to === "RETURNED")
      await enqueueMilestone(order, to, new Date(), session);
    await OrderEvent.create(
      [
        {
          orderId: id,
          kind: "STATUS",
          type: `ORDER_${to}`,
          source: actor === "courier" ? "DELIVERY_PROVIDER" : "INTERNAL",
          fromStatus: from,
          toStatus: to,
          actor,
          message: `${from} → ${to}`,
        },
      ],
      { session },
    );
    return order;
  };
  return sessionOverride ? run(sessionOverride) : transaction(run);
}
