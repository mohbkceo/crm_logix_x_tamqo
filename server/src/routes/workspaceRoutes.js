import { Router } from "express";
import { z } from "zod";
import {
  Customer,
  LogixProduct,
  Order,
  OrderEvent,
  Shipment,
  TamqoPlan,
} from "../models/index.js";
import { TrackingEvent, TrackingIssue } from "../models/tracking.js";
import { User } from "../models/security.js";
import {
  businessContext,
  can,
  hasBusinessAccess,
  orderContext,
  orderScope,
  P,
  requirePermission,
} from "../authorization.js";
import {
  escapeRegex,
  objectId,
  orderFilter,
  pagination,
} from "../services/filters.js";
import { trackingScope } from "../services/trackingService.js";
import { userFilter } from "./securityRoutes.js";
import { cloudinaryConfigured } from "../services/cloudinaryStorage.js";
import { customerSearch, customersInContext } from "./customerRoutes.js";
import { reportingRange } from "../domain/period.js";
import { COURIER_STAGES } from "../../../shared/tracking.js";

export const workspaceRoutes = Router();
workspaceRoutes.get(
  "/media-status",
  requirePermission(P.settings.view),
  (_req, res) => res.json({ configured: cloudinaryConfigured() }),
);
const orderRead = (user) =>
  can(user, P.orders.viewAll) || can(user, P.orders.viewOwn);
const visibleOrders = (user) => orderScope(user, !can(user, P.orders.viewAll));
const live = { deletedAt: { $exists: false } };
const outstanding = {
  $gt: [
    { $ifNull: ["$payment.amountToCollect", 0] },
    { $ifNull: ["$payment.amountCollected", 0] },
  ],
};
const eventActor = {
  $cond: [{ $eq: [{ $type: "$actor" }, "string"] }, "$actor", "$actor.name"],
};

workspaceRoutes.get("/overview", async (req, res) => {
  const { user, query } = req;
  const context = orderContext(user, query.context);
  const business = query.context;
  const orders = orderRead(user)
    ? { ...visibleOrders(user), ...context }
    : null;
  const tracking =
    can(user, P.tracking.view) &&
    business !== "TAMQO" &&
    hasBusinessAccess(user, "LOGIX")
      ? { ...trackingScope(user), ...context, ...live }
      : null;
  const counts = {};
  if (orders)
    Object.assign(counts, {
      confirmation: [orders, { status: "NEW" }],
      failed: [orders, { status: "FAILED_DELIVERY" }],
      ...(business !== "LOGIX" && hasBusinessAccess(user, "TAMQO")
        ? { activation: [orders, orderFilter({ subscription: "PENDING" })] }
        : {}),
      ...(can(user, P.finance.viewBalance)
        ? {
            outstanding: [
              orders,
              {
                $expr: outstanding,
                status: { $nin: ["CANCELLED", "RETURNED"] },
              },
            ],
          }
        : {}),
    });
  if (tracking)
    Object.assign(counts, {
      design: [
        tracking,
        {
          "tracking.stage": "PREPARING",
          status: { $nin: COURIER_STAGES },
          "tracking.courierOwned": { $ne: true },
        },
      ],
      production: [
        tracking,
        {
          "tracking.stage": "AT_PRODUCTION",
          status: { $nin: COURIER_STAGES },
          "tracking.courierOwned": { $ne: true },
        },
      ],
      shipping: [
        tracking,
        {
          $or: [
            { status: "READY_TO_SHIP" },
            {
              "tracking.stage": "READY_TO_SHIP",
              status: { $in: ["NEW", "CONFIRMED", "PREPARING"] },
            },
          ],
        },
      ],
      ...(can(user, P["tracking.issue"].view)
        ? { issues: [tracking, { "tracking.openIssues": { $gt: 0 } }] }
        : {}),
    });
  res.json(
    Object.fromEntries(
      await Promise.all(
        Object.entries(counts).map(async ([key, filters]) => [
          key,
          await Order.countDocuments({ $and: filters }),
        ]),
      ),
    ),
  );
});

function scopedOrderJoin(scope) {
  return [
    {
      $lookup: {
        from: Order.collection.name,
        localField: "orderId",
        foreignField: "_id",
        pipeline: [
          { $match: scope },
          {
            $project: {
              orderNumber: 1,
              businessType: 1,
              "tracking.designerId": 1,
              "tracking.productionId": 1,
            },
          },
        ],
        as: "order",
      },
    },
    { $unwind: "$order" },
  ];
}

async function pageResults(model, pipeline, query, sort) {
  const { skip, limit, page } = pagination(query);
  const [data] = await model.aggregate([
    ...pipeline,
    {
      $facet: {
        items: [{ $sort: sort }, { $skip: skip }, { $limit: limit }],
        count: [{ $count: "total" }],
      },
    },
  ]);
  return { items: data.items, total: data.count[0]?.total || 0, page, limit };
}

workspaceRoutes.get(
  "/activity",
  requirePermission(P.orders.viewOwn, P.orders.viewAll, P.tracking.view),
  async (req, res) => {
    const { user, query } = req;
    const context = {
      ...orderContext(user, query.context),
      ...(query.customer ? { customerId: objectId(query.customer) } : {}),
    };
    const orderEvents = [
      ...scopedOrderJoin({ ...visibleOrders(user), ...context }),
      {
        $project: {
          order: 1,
          event: "$kind",
          from: "$fromStatus",
          to: "$toStatus",
          actor: eventActor,
          at: "$createdAt",
        },
      },
    ];
    const trackingEvents =
      can(user, P.tracking.view) && query.context !== "TAMQO"
        ? [
            ...(!can(user, P["tracking.issue"].view)
              ? [
                  {
                    $match: {
                      kind: {
                        $nin: [
                          "TRACKING_ISSUE_CREATED",
                          "TRACKING_ISSUE_RESOLVED",
                        ],
                      },
                    },
                  },
                ]
              : []),
            ...scopedOrderJoin({ ...trackingScope(user), ...context, ...live }),
            {
              $project: {
                order: 1,
                event: "$kind",
                from: "$previousStage",
                to: "$newStage",
                actor: "$actor.name",
                at: 1,
                tracking: { $literal: true },
              },
            },
          ]
        : null;
    if (orderRead(user)) {
      if (trackingEvents)
        orderEvents.push({
          $unionWith: {
            coll: TrackingEvent.collection.name,
            pipeline: trackingEvents,
          },
        });
      return res.json(
        await pageResults(OrderEvent, orderEvents, query, { at: -1, _id: -1 }),
      );
    }
    res.json(
      trackingEvents
        ? await pageResults(TrackingEvent, trackingEvents, query, {
            at: -1,
            _id: -1,
          })
        : { items: [], total: 0, page: 1, limit: 20 },
    );
  },
);

workspaceRoutes.get(
  "/issues",
  requirePermission(P["tracking.issue"].view),
  async (req, res) => {
    const { user, query } = req;
    const context = orderContext(user, query.context);
    const view = z
      .enum(["OPEN", "BLOCKING", "CRITICAL", "RESOLVED"])
      .parse(query.view || "OPEN");
    const match = {
      status: view === "RESOLVED" ? "RESOLVED" : "OPEN",
      ...(view === "BLOCKING" ? { blocking: true } : {}),
      ...(view === "CRITICAL" ? { severity: "CRITICAL" } : {}),
      ...(query.order ? { orderId: objectId(query.order) } : {}),
      ...(query.team
        ? {
            "typeSnapshot.responsibleTeam": z
              .string()
              .max(40)
              .parse(query.team),
          }
        : {}),
    };
    const pipeline = [
      { $match: match },
      ...scopedOrderJoin({ ...trackingScope(user), ...context, ...live }),
      ...(query.employee
        ? [
            {
              $match: {
                $or: [
                  { "order.tracking.designerId": objectId(query.employee) },
                  { "order.tracking.productionId": objectId(query.employee) },
                ],
              },
            },
          ]
        : []),
      {
        $project: {
          order: 1,
          typeSnapshot: 1,
          severity: 1,
          blocking: 1,
          status: 1,
          createdAt: 1,
          resolvedAt: 1,
        },
      },
    ];
    res.json(
      await pageResults(TrackingIssue, pipeline, query, {
        blocking: -1,
        createdAt: 1,
        _id: 1,
      }),
    );
  },
);

workspaceRoutes.get(
  "/issue-metrics",
  requirePermission(P.tracking.view),
  requirePermission(P["tracking.issue"].view),
  async (req, res) => {
    const { user, query } = req;
    const range = reportingRange(query);
    const [totals] = await TrackingIssue.aggregate([
      { $match: { createdAt: { $gte: range.start, $lt: range.end } } },
      ...scopedOrderJoin({
        ...trackingScope(user),
        ...orderContext(user, query.context),
        ...live,
      }),
      {
        $group: {
          _id: null,
          reported: { $sum: 1 },
          open: { $sum: { $cond: [{ $eq: ["$status", "OPEN"] }, 1, 0] } },
          blocking: {
            $sum: {
              $cond: [
                { $and: [{ $eq: ["$status", "OPEN"] }, "$blocking"] },
                1,
                0,
              ],
            },
          },
          resolved: {
            $sum: { $cond: [{ $eq: ["$status", "RESOLVED"] }, 1, 0] },
          },
        },
      },
      { $project: { _id: 0 } },
    ]);
    res.json(totals || { reported: 0, open: 0, blocking: 0, resolved: 0 });
  },
);

workspaceRoutes.get(
  "/payments",
  requirePermission(P.finance.viewBalance),
  requirePermission(P.orders.viewOwn, P.orders.viewAll),
  async (req, res) => {
    const { user, query } = req;
    const view = z
      .enum(["OUTSTANDING", "PREPAYMENTS", "PAID", "COLLECTED", "ALL"])
      .parse(query.view || "OUTSTANDING");
    const filter = {
      ...visibleOrders(user),
      ...orderContext(user, query.context),
      status: { $nin: ["CANCELLED", "RETURNED"] },
      ...(view === "OUTSTANDING" ? { $expr: outstanding } : {}),
      ...(view === "PREPAYMENTS"
        ? { "payment.amountPaidOnline": { $gt: 0 } }
        : {}),
      ...(view === "COLLECTED"
        ? { "payment.amountCollected": { $gt: 0 } }
        : {}),
      ...(view === "PAID" ? { $expr: { $not: [outstanding] } } : {}),
    };
    res.json(
      await pageResults(
        Order,
        [
          { $match: filter },
          {
            $project: {
              orderNumber: 1,
              businessType: 1,
              status: 1,
              payment: 1,
              refundedAmount: 1,
              createdAt: 1,
              outstanding: {
                $max: [
                  0,
                  {
                    $round: [
                      {
                        $subtract: [
                          { $ifNull: ["$payment.amountToCollect", 0] },
                          { $ifNull: ["$payment.amountCollected", 0] },
                        ],
                      },
                      2,
                    ],
                  },
                ],
              },
            },
          },
        ],
        query,
        { createdAt: -1, _id: -1 },
      ),
    );
  },
);

workspaceRoutes.get("/search", async (req, res) => {
  const { user, query } = req;
  const term = z.string().trim().min(2).max(100).parse(query.q);
  const context = businessContext(user, query.context);
  const scope = orderContext(user, context);
  const pattern = { $regex: escapeRegex(term), $options: "i" };
  const results = {};
  const queue = [];
  const add = (key, request) =>
    queue.push(
      request.then((rows) => {
        results[key] = rows;
      }),
    );
  if (orderRead(user))
    add(
      "orders",
      Order.aggregate([
        { $match: { ...visibleOrders(user), ...scope } },
        {
          $lookup: {
            from: Shipment.collection.name,
            localField: "_id",
            foreignField: "orderId",
            pipeline: [{ $project: { tracking: 1 } }],
            as: "parcel",
          },
        },
        {
          $match: {
            $or: [
              "orderNumber",
              "customer.name",
              "customer.phoneA",
              "customer.normalizedPhone",
              "parcel.tracking",
            ].map((key) => ({ [key]: pattern })),
          },
        },
        { $sort: { createdAt: -1, _id: -1 } },
        { $limit: 6 },
        {
          $project: {
            orderNumber: 1,
            label: "$customer.name",
            tracking: { $arrayElemAt: ["$parcel.tracking", 0] },
          },
        },
      ]),
    );
  if (can(user, P.customers.view))
    add(
      "customers",
      Customer.aggregate([
        ...customersInContext(user, context, customerSearch(pattern)),
        { $sort: { name: 1, _id: 1 } },
        { $limit: 6 },
        { $project: { name: 1, phoneA: 1 } },
      ]),
    );
  for (const [business, key, model, permissions] of [
    ["LOGIX", "products", LogixProduct, P.logixProducts],
    ["TAMQO", "plans", TamqoPlan, P.tamqoPlans],
  ]) {
    if (
      (!context || context === business) &&
      hasBusinessAccess(user, business) &&
      (can(user, permissions.view) || can(user, permissions.manage))
    )
      add(
        key,
        model
          .find({ name: pattern })
          .select("name")
          .sort({ name: 1, _id: 1 })
          .limit(6)
          .lean()
          .exec(),
      );
  }
  if (["ADMIN", "SUPER_ADMIN"].includes(user.role) && can(user, P.users.view)) {
    add(
      "employees",
      User.find({
        $and: [
          userFilter(user),
          { name: pattern },
          ...(context ? [{ businessAccess: context }] : []),
        ],
      })
        .select("name")
        .sort({ name: 1, _id: 1 })
        .limit(6)
        .lean()
        .exec(),
    );
  }
  await Promise.all(queue);
  res.json(results);
});
