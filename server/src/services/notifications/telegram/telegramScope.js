import { can, P, orderScope, analyticsScope } from "../../../authorization.js";
import { Order, Shipment } from "../../../models/index.js";
import { trackingScope } from "../../trackingService.js";
import { autoOrderScope } from "../../autoOrderService.js";
import { PENDING_CONFIRMATION } from "../../../../../shared/confirmation.js";
import { assert } from "../../../errors.js";
import { orderFilter, escapeRegex } from "../../filters.js";
import { currentIsLegacy } from "../../../core/tenancy/context.js";

export function rights(user) {
  const sales = can(user, P.orders.viewOwn) || can(user, P.orders.viewAll);
  const track = user.telegramTracking !== false && can(user, P.tracking.view);
  const auto = user.telegramAuto !== false && can(user, P.autoOrders.view);
  const reports = [
    P.analytics.viewOwn,
    P.analytics.viewBusiness,
    P.analytics.viewGlobal,
  ].some((p) => can(user, p));
  return {
    sales,
    track,
    auto,
    reports,
    create: currentIsLegacy() && can(user, P.orders.create),
    imports: can(user, P.imports.view) && can(user, P.imports.execute),
  };
}
export function visibility(user) {
  const { sales, track, auto } = rights(user);
  const scopes = [];
  if (sales) scopes.push(orderScope(user, !can(user, P.orders.viewAll)));
  if (track) scopes.push(trackingScope(user));
  if (auto) scopes.push(autoOrderScope(user));
  assert(scopes.length, "Order access denied.", 403);
  return { deletedAt: { $exists: false }, $or: scopes };
}
export async function orderAccess(user, id, session = null) {
  const { sales, track, auto } = rights(user);
  const matches = async (scope) =>
    Boolean(
      await Order.exists({
        _id: id,
        deletedAt: { $exists: false },
        ...scope,
      }).session(session),
    );
  const commercial =
    sales && (await matches(orderScope(user, !can(user, P.orders.viewAll))));
  const production = track && (await matches(trackingScope(user)));
  const automated = auto && (await matches(autoOrderScope(user)));
  assert(
    commercial || production || automated,
    "This order is outside your current workspace.",
    403,
  );
  return { commercial, production, automated };
}
export function uploadCategories(user, order, access) {
  const result = [];
  if (
    (access.commercial || access.automated) &&
    (can(user, P.orders.updateAll) ||
      (can(user, P.orders.updateOwn) &&
        String(order.createdBy?.userId) === String(user._id)))
  )
    result.push("Reference");
  if (access.production && can(user, P.tracking.uploadDesign))
    result.push("Draft");
  if (access.production && can(user, P.tracking.approveDesign))
    result.push("Approved", "Production");
  return result;
}
export const queues = {
  mine: "Created by me",
  assigned: "Assigned to me",
  confirmed: "Confirmed by me",
  waiting: "Preparing",
  factory: "At production",
  ready: "Ready to ship",
  issues: "Open issues",
  free: "Unassigned design",
  calls: "Confirmation",
  failed: "Failed delivery",
  search: "Search",
  report: "My report orders",
};
export async function queueFilter(
  user,
  { queue, filters = {}, search = "" },
  now = new Date(),
) {
  const { sales, auto, track, reports } = rights(user);
  const own = { "createdBy.userId": user._id };
  const assigned = [
    ...(track
      ? [
          { "tracking.designerId": user._id },
          { "tracking.productionId": user._id },
        ]
      : []),
    ...(auto ? [{ "confirmation.assignee.userId": user._id }] : []),
  ];
  const production = track && trackingScope(user);
  const automatic = auto && autoOrderScope(user);
  const commercial = sales && orderScope(user, !can(user, P.orders.viewAll));
  const source = {
    mine: sales && [commercial, own],
    assigned: assigned.length && [{ $or: assigned }],
    confirmed: (auto || sales) && [
      {
        $or: [
          ...(auto ? [{ "confirmation.confirmedBy.userId": user._id }] : []),
          ...(sales
            ? [
                {
                  statusHistory: {
                    $elemMatch: {
                      status: "CONFIRMED",
                      "actor.userId": user._id,
                    },
                  },
                },
              ]
            : []),
        ],
      },
    ],
    report: reports && sales && [analyticsScope(user), own],
    waiting: track && [production, { "tracking.stage": "PREPARING" }],
    free: track && [
      production,
      { "tracking.stage": "PREPARING", "tracking.designerId": null },
    ],
    factory: track && [production, { "tracking.stage": "AT_PRODUCTION" }],
    ready: track && [production, { "tracking.stage": "READY_TO_SHIP" }],
    issues: track &&
      can(user, P["tracking.issue"].view) && [
        production,
        { "tracking.openIssues": { $gt: 0 } },
      ],
    calls: auto && [
      automatic,
      {
        confirmationHold: true,
        "confirmation.status": { $in: PENDING_CONFIRMATION },
        "confirmation.assignee.userId": { $in: [user._id, null] },
        $or: [
          { "confirmation.callbackAt": null },
          { "confirmation.callbackAt": { $lte: now } },
        ],
      },
    ],
    failed: sales && [commercial, { status: "FAILED_DELIVERY" }],
    search: [],
  }[queue];
  assert(Array.isArray(source), "This queue is unavailable.", 403);
  const clauses = [visibility(user), ...source, orderFilter(filters)];
  if (search) {
    const pattern = {
      $regex: escapeRegex(search.slice(0, 100)),
      $options: "i",
    };
    const numbers = await Shipment.distinct("orderId", { tracking: pattern });
    const fields = [
      "orderNumber",
      "customer.name",
      "customer.phoneA",
      "customer.phoneB",
      "customer.normalizedPhone",
      "items.name",
      "location.wilayaName",
      "location.commune",
      "status",
    ];
    clauses.push({
      $or: [
        ...fields.map((key) => ({ [key]: pattern })),
        { _id: { $in: numbers } },
      ],
    });
  }
  return { $and: clauses };
}
export const queueSort = (queue) =>
  queue === "calls"
    ? { "confirmation.callbackAt": -1, createdAt: 1, _id: 1 }
    : ["waiting", "free", "factory", "ready", "issues"].includes(queue)
      ? { "tracking.important": -1, "tracking.stageEnteredAt": 1, _id: 1 }
      : { createdAt: -1, _id: -1 };
