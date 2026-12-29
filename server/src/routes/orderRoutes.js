import {getDraft,adoptDraft,existingOrder} from "./telegramMiniRoutes.js";
import { Router } from "express";
import { z } from "zod";
import { Order, OrderEvent, Shipment } from "../models/index.js";
import {
  createOrder,
  editOrder,
  deleteOrder,
  refundOrder,
  transition,
  transaction,
  cancelOrder,
} from "../services/orderService.js";
import {
  releaseOrderCreated,
} from "../services/notifications/notificationOutboxService.js";
import {
  orderFilter,
  pagination,
  objectId,
  escapeRegex,
} from "../services/filters.js";
import { assert } from "../errors.js";

import { canTransition } from "../domain/order.js";
import { STATUSES } from "../constants.js";
import {
  P,
  can,
  orderBusinesses,
  requireBusinesses,
  requireOwnOrAll,
  orderScope,
  orderContext,
} from "../authorization.js";
import { deliveryService } from "../services/delivery/deliveryService.js";
import { supportsReadiness } from "../services/delivery/deliveryProviderFactory.js";
import { DeliveryAgency } from "../models/delivery.js";
import { eligible, moveStage, stageTargets, trackingScope } from "../services/trackingService.js";
const router = Router();
router.use(async (req, _res, next) => {
  const parts = req.path.split("/").filter(Boolean),
    id = parts[0];
  if (!id) {
    if (req.method === "POST") {
      assert(can(req.user, P.orders.create), "Order creation denied", 403);
      requireBusinesses(req.user, [
        ...new Set((req.body.items || []).map((item) => item.business)),
      ]);
    } else
      assert(
        can(req.user, P.orders.viewOwn) || can(req.user, P.orders.viewAll),
        "Order view denied",
        403,
      );
  } else {
    const order = await Order.findById(objectId(id));
    assert(order, "Order not found", 404);
    if (req.method === "GET") {
      requireOwnOrAll(req.user, order, P.orders.viewOwn, P.orders.viewAll);
      if (order.deletedAt)
        assert(can(req.user, P.orders.deleteAll), "Deleted order access denied", 403);
    } else {
      requireBusinesses(req.user, orderBusinesses(order));
      const action = parts[1];
      if (req.method === "DELETE")
        requireOwnOrAll(req.user, order, P.orders.deleteOwn, P.orders.deleteAll);
      else if (action === "refund")
        requireOwnOrAll(req.user, order, P.orders.refundOwn, P.orders.refundAll);
      else if (req.method === "PATCH")
        requireOwnOrAll(req.user, order, P.orders.updateOwn, P.orders.updateAll);
      else {
      const permission =
        action === "confirm"
          ? P.orders.confirm
          : action === "cancel"
            ? P.orders.cancel
            : action === "status"
              ? req.body.status === "CONFIRMED"
                ? P.orders.confirm
                : P.orders.prepare
              : action === "shipment"
                ? parts[2] === "ready"
                  ? P.orders.markReady
                  : parts[2] === "refresh" || parts[2] === "reconcile"
                    ? P.orders.refreshTracking
                    : P.orders.createShipment
                : null;
      if (permission)
        assert(can(req.user, permission), "Order action denied", 403);
      else requireOwnOrAll(req.user, order);
      }
      if (req.method === "PATCH")
        requireBusinesses(req.user, [
          ...new Set((req.body.items || []).map((item) => item.business)),
        ]);
      assert(!order.deletedAt, "Deleted orders cannot be changed.", 409);
      // An automated order on confirmation hold can be corrected (PATCH) but
      // takes no operational action before telephone confirmation.
      assert(!order.confirmationHold || req.method === "PATCH",
        "This automated order awaits telephone confirmation in Orders (auto).", 409);
    }
  }
  next();
});
router.post("/", async (req, res) => {
  // Images upload in follow-up requests; the Telegram job waits for them.
  const expectedImages = z.coerce.number().int().min(0).max(6).catch(0)
    .parse(req.body?.notificationImageCount ?? 0);
  const draft=req.telegram?await getDraft(req,req.body.draftId):null;
  if(draft?.orderId)return res.json(await existingOrder(req,draft));
  if(draft)assert(draft.form && draft.__v===req.body.draftRevision,"Review the latest draft before submitting.",409);
  const order = await createOrder(req.body, req.actor, { notify: true, expectedImages:draft?0:expectedImages,
    ...(draft?{onCreated:(created,session)=>adoptDraft(req,draft,created,session)}:{})
  });
  const delivery = await deliveryService.createAutomatically(order, req.actor).catch(()=>({shipmentSync:{attempted:true,success:false,error:"Order saved. Check shipment in CRM."}}));
  // Release only after courier synchronization so the notification carries
  // the latest Shipment tracking. Never fails the response.
  await releaseOrderCreated(order._id);
  // Reload revision/status changed by shipment synchronization, with the committed
  // order as fallback if the database becomes unavailable after creation.
  const current = await Order.findById(order._id)
    .lean()
    .catch(() => null);
  if(draft)return res.status(201).json({_id:order._id,orderNumber:order.orderNumber,revision:(current||order).revision,tracking:delivery?.shipment?.tracking,shipmentSync:delivery?.shipmentSync});
  res.status(201).json({ ...(current || order.toObject()), ...delivery });
});
router.get("/", async (req, res) => {
  if (req.query.deleted === "only")
    assert(can(req.user, P.orders.deleteAll), "Trash access denied", 403);
  const filter = {
      $and: [
        orderFilter(req.query),
        orderScope(req.user, !can(req.user, P.orders.viewAll), req.query.deleted === "only"),
        orderContext(req.user, req.query.context),
      ],
    },
    p = pagination(req.query);
  if (req.query.deleted === "only")
    filter.$and[0].deletedAt = { $exists: true };
  if (req.query.work) {
    const view = z.enum(["attention", "assigned", "available", "progress", "completed"]).parse(req.query.work);
    const liveStatus = { $nin: ["DELIVERED", "RETURNED", "CANCELLED"] };
    const views = {
      attention: { $or: [
        { status: "NEW" }, { status: "FAILED_DELIVERY" },
        { status: { $in: ["CONFIRMED", "PREPARING", "DELIVERED"] }, tamqoActivatedAt: null, "items.business": "TAMQO" },
      ] },
      assigned: { "createdBy.userId": req.user._id, status: liveStatus },
      available: can(req.user, P.orders.confirm) ? { status: "NEW" } : { _id: { $exists: false } },
      progress: { status: { $nin: ["NEW", "DELIVERED", "RETURNED", "CANCELLED"] } },
      completed: { status: { $in: ["DELIVERED", "RETURNED", "CANCELLED"] } },
    };
    filter.$and.push(views[view]);
  }
  if (req.query.tracking || req.query.search) {
    const trackingRegex = { $regex: escapeRegex(req.query.tracking || req.query.search), $options: "i" };
    if (req.query.tracking) {
      const ids = await Shipment.find({ tracking: trackingRegex }).distinct("orderId");
      filter._id = { $in: ids };
    } else {
      const orderFields = filter.$and[0].$or;
      delete filter.$and[0].$or;
      const ids = await Shipment.find({ tracking: trackingRegex }).distinct("orderId");
      filter.$or = [...orderFields, { _id: { $in: ids } }];
    }
  }
  const [items, total] = await Promise.all([
    Order.find(filter)
      .select("-originalData -statusHistory")
      .sort({ createdAt: req.query.work && req.query.work !== "completed" ? 1 : -1, _id: -1 })
      .skip(p.skip)
      .limit(p.limit)
      .lean(),
    Order.countDocuments(filter),
  ]);
  const shipments = await Shipment.find({
    orderId: { $in: items.map((o) => o._id) },
  })
    .select("orderId tracking syncStatus")
    .lean();
  res.json({
    items: items.map((o) => ({
      ...o,
      shipment:
        shipments.find((s) => String(s.orderId) === String(o._id)) || null,
    })),
    total,
    page: p.page,
    limit: p.limit,
  });
});
router.param("id", (req, _res, next, id) => {
  objectId(id);
  next();
});
router.get("/:id", async (req, res) => {
  const [order, shipment] = await Promise.all([
    Order.findById(req.params.id).select("-originalData").lean(),
    Shipment.findOne({ orderId: req.params.id })
      .select("-sanitizedProviderData")
      .lean(),
  ]);
  assert(order, "Order not found", 404);
  const deliveryAgency = await DeliveryAgency.findById(order.delivery?.agencyId)
    .select("integrationType apiProvider capabilities config.abex.states")
    .lean();
  const productionOrder = eligible(order);
  const trackingAvailable = productionOrder && can(req.user, P.tracking.view) &&
    Boolean(await Order.exists({ ...trackingScope(req.user), _id: order._id }));
  const productionReady = trackingAvailable &&
    supportsReadiness(deliveryAgency, shipment) &&
    shipment?.tracking && String(shipment.agencyId) === String(order.delivery?.agencyId) &&
    stageTargets(req.user, order, shipment).includes('READY_TO_SHIP');
  if (deliveryAgency) delete deliveryAgency.config;
  if(req.telegram)order.images=order.images.map(({_id,category})=>({_id,category}));
  res.json({
    ...order,
    shipment,
    deliveryAgency,
    trackingAvailable,
    allowedStatuses: STATUSES.filter((s) =>
      s === 'READY_TO_SHIP' && productionOrder ? Boolean(productionReady) : canTransition(order.status, s, order.businessType),
    ),
  });
});
router.patch("/:id", async (req,res)=>{
 const saved=await editOrder(req.params.id,req.body,req.actor);
 if(req.telegram)return res.json({_id:saved._id,orderNumber:saved.orderNumber,revision:saved.revision,shipmentSync:saved.shipmentSync});
 res.json(saved);
});
router.delete("/:id", async (req, res) => {
  const body = z.object({ revision: z.number().int().min(0),
    reason: z.string().max(2000).optional(), providerDeletionConfirmed: z.boolean().optional() }).parse(req.body);
  res.json(await deleteOrder(req.params.id, body, req.actor));
});
router.post("/:id/refund", async (req, res) => {
  const body = z.object({ revision: z.number().int().min(0),
    amount: z.number().finite().positive(), note: z.string().max(2000).optional(),
    allocation: z.enum(["LOGIX", "TAMQO", "WHOLE"]).optional() }).parse(req.body);
  res.json(await refundOrder(req.params.id, body, req.actor));
});
router.get("/:id/timeline", async (req, res) => {
  const filter = { orderId: req.params.id };
  const query = OrderEvent.find(filter).select("-data");
  if (req.query.page === undefined && req.query.limit === undefined)
    return res.json(await query.sort({ createdAt: 1, _id: 1 }).lean());
  const { page, skip, limit } = pagination(req.query);
  const [items, total] = await Promise.all([
    query.sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
    OrderEvent.countDocuments(filter),
  ]);
  res.json({ items, total, page, limit });
});
router.post("/:id/confirm", async (req, res) =>
  res.json(await transition(req.params.id, "CONFIRMED", req.actor)),
);
router.post("/:id/cancel", async (req, res) => {
  const confirmed = z
    .boolean()
    .optional()
    .parse(req.body.providerCancellationConfirmed);
  res.json(await cancelOrder(req.params.id, req.actor, { providerCancellationConfirmed: confirmed }));
});
router.post("/:id/status", async (req, res) => {
  const status = z.enum(STATUSES).parse(req.body.status);
  assert(
    !["READY_TO_SHIP", "CANCELLED"].includes(status),
    "Use the dedicated ready or cancel action.",
  );
  res.json(await transition(req.params.id, status, req.actor));
});
router.post("/:id/activate", async (req, res) =>
  res.json(
    await transaction(async (session) => {
      const order = await Order.findById(req.params.id).session(session);
      assert(order, "Order not found", 404);
      assert(!order.deletedAt, "Deleted orders cannot be changed.", 409);
      assert(
        order.items.some((i) => i.business === "TAMQO") &&
          !["NEW", "CANCELLED", "RETURNED", "RETURNING"].includes(order.status),
        "Confirm an eligible Tamqo order first.",
        409,
      );
      if (!order.tamqoActivatedAt) {
        order.tamqoActivatedAt = new Date();
        order.lastUpdatedBy = req.actor;
        order.revision++;
        await order.save({ session });
        await OrderEvent.create(
          [
            {
              orderId: order._id,
              kind: "ACTIVATED",
              type: "TAMQO_ACTIVATED",
              actor: req.actor,
              message: "Tamqo subscription activated",
            },
          ],
          { session },
        );
      }
      return order;
    }),
  ),
);
router.post("/:id/payment", async (req, res) =>
  res.json(
    await transaction(async (session) => {
      const amount = z
        .number()
        .finite()
        .min(0)
        .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 0.0001)
        .parse(req.body.amountCollected);
      const order = await Order.findById(req.params.id).session(session);
      assert(order, "Order not found", 404);
      assert(!order.deletedAt, "Deleted orders cannot be changed.", 409);
      assert(Math.round((order.refundedAmount || 0) * 100) <=
        Math.round(order.payment.amountPaidOnline * 100) + Math.round(amount * 100),
        "Collection cannot be below money already refunded.", 409);
      assert(
        !["CANCELLED", "RETURNED"].includes(order.status),
        "Cannot collect on a cancelled or returned order.",
        409,
      );
      assert(
        amount <= order.payment.amountToCollect,
        "Collection cannot exceed the courier balance.",
      );
      const before = order.payment.amountCollected;
      order.payment.amountCollected = amount;
      order.revision++;
      await order.save({ session });
      await OrderEvent.create(
        [
          {
            orderId: order._id,
            kind: "PAYMENT",
            type: "PAYMENT_UPDATED",
            actor: req.actor,
            message: `Courier collection updated to ${amount} DA`,
            data: { before, after: amount },
          },
        ],
        { session },
      );
      return order;
    }),
  ),
);
router.post("/:id/shipment", async (req, res) =>
  res.json(await deliveryService.create(req.params.id, req.actor, req.body)),
);
router.post("/:id/shipment/ready", async (req, res) => {
  const order = await Order.findById(req.params.id);
  const expectedRevision = z.number().int().min(0).optional().parse(req.body?.expectedRevision);
  if (eligible(order)) {
    await moveStage(req.user, req.params.id, { targetStage: "READY_TO_SHIP", expectedRevision: expectedRevision ?? order.revision });
    return res.json(await Shipment.findOne({ orderId: order._id }));
  }
  res.json(await deliveryService.ready(req.params.id, req.actor, { expectedRevision }));
});
router.post("/:id/shipment/refresh", async (req, res) =>
  res.json(await deliveryService.refresh(req.params.id, req.actor)),
);
router.post("/:id/shipment/reconcile", async (req, res) => {
  const body = z
    .object({
      tracking: z.string().optional(),
      absentConfirmed: z.boolean().optional(),
    })
    .parse(req.body);
  res.json(
    await deliveryService.reconcile(
      req.params.id,
      body.tracking,
      body.absentConfirmed,
      req.actor,
    ),
  );
});
export default router;
