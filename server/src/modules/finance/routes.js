import { Router } from "express";
import { z } from "zod";
import { assert } from "../../errors.js";
import { P, can, orderScope, requireBusinesses } from "../../authorization.js";
import { Order, Expense } from "../../models/index.js";

// Generalized finance summary by brand, for every organization. Distinguishes
// booked revenue, delivered revenue, cash and profitability:
//   - leads awaiting telephone confirmation and deleted orders are excluded;
//   - booked revenue: brand allocations of orders that are not cancelled or
//     returned, minus refunds allocated to the brand;
//   - delivered revenue: the same for delivered orders only;
//   - cash: online payments + courier collections − refunds;
//   - contribution: delivered revenue − cost of goods (item cost snapshots)
//     − expenses of the brand.
// Legacy orders without allocation records fall back to their stored
// LOGIX/TAMQO revenue fields, so results are identical before and after the
// platform backfill. Amounts are summed in cents.
export const financeRoutes = Router();

const centsOf = (expr) => ({ $round: [{ $multiply: [{ $ifNull: [expr, 0] }, 100] }, 0] });
const allocationsExpr = {
  $cond: [
    { $gt: [{ $size: { $ifNull: ["$revenueAllocations", []] } }, 0] },
    "$revenueAllocations",
    {
      $filter: {
        input: [
          { brandCode: "LOGIX", amount: "$logixRevenue" },
          { brandCode: "TAMQO", amount: "$tamqoRevenue" },
        ],
        as: "a",
        cond: { $in: ["$$a.brandCode", { $ifNull: ["$items.business", []] }] },
      },
    },
  ],
};
const refundAllocationsExpr = {
  $reduce: {
    input: { $ifNull: ["$refunds", []] },
    initialValue: [],
    in: {
      $concatArrays: [
        "$$value",
        {
          $cond: [
            { $gt: [{ $size: { $ifNull: ["$$this.brandAllocations", []] } }, 0] },
            "$$this.brandAllocations",
            [
              { brandCode: "LOGIX", amount: { $ifNull: ["$$this.allocations.LOGIX", 0] } },
              { brandCode: "TAMQO", amount: { $ifNull: ["$$this.allocations.TAMQO", 0] } },
            ],
          ],
        },
      ],
    },
  },
};

financeRoutes.get("/summary", async (req, res) => {
  assert(
    [P.finance.viewBalance, P.analytics.viewBusiness, P.analytics.viewGlobal].some((p) => can(req.user, p)),
    "Finance permission required",
    403,
  );
  const q = z
    .object({
      from: z.coerce.date().optional(),
      to: z.coerce.date().optional(),
      brand: z.string().trim().toUpperCase().max(30).optional(),
    })
    .parse(req.query);
  if (q.brand) requireBusinesses(req.user, [q.brand]);
  const created = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lt: q.to } : {}) };
  const match = { $and: [orderScope(req.user), ...(Object.keys(created).length ? [{ createdAt: created }] : [])] };
  const allowed = req.user.role === "SUPER_ADMIN" ? null : req.user.businessAccess || [];

  const rows = await Order.aggregate([
    { $match: match },
    {
      $project: {
        status: 1,
        active: { $not: [{ $in: ["$status", ["CANCELLED", "RETURNED"]] }] },
        delivered: { $eq: ["$status", "DELIVERED"] },
        allocations: allocationsExpr,
        refunds: refundAllocationsExpr,
        items: 1,
        deliveryCharged: 1,
        paidOnline: "$payment.amountPaidOnline",
        collected: "$payment.amountCollected",
        toCollect: "$payment.amountToCollect",
        refundedAmount: 1,
      },
    },
    {
      $facet: {
        brands: [
          { $unwind: "$allocations" },
          {
            $group: {
              _id: "$allocations.brandCode",
              orders: { $sum: 1 },
              booked: { $sum: { $cond: ["$active", centsOf("$allocations.amount"), 0] } },
              delivered: { $sum: { $cond: ["$delivered", centsOf("$allocations.amount"), 0] } },
            },
          },
        ],
        refunds: [
          { $unwind: "$refunds" },
          { $group: { _id: "$refunds.brandCode", all: { $sum: centsOf("$refunds.amount") }, delivered: { $sum: { $cond: ["$delivered", centsOf("$refunds.amount"), 0] } }, active: { $sum: { $cond: ["$active", centsOf("$refunds.amount"), 0] } } } },
        ],
        costs: [
          { $match: { delivered: true } },
          { $unwind: "$items" },
          { $group: { _id: "$items.business", cost: { $sum: { $multiply: [centsOf("$items.unitCost"), "$items.quantity"] } }, costed: { $sum: { $cond: [{ $ifNull: ["$items.unitCost", false] }, 1, 0] } }, lines: { $sum: 1 } } },
        ],
        totals: [
          {
            $group: {
              _id: null,
              orders: { $sum: 1 },
              activeOrders: { $sum: { $cond: ["$active", 1, 0] } },
              deliveredOrders: { $sum: { $cond: ["$delivered", 1, 0] } },
              deliveryCharged: { $sum: { $cond: ["$active", centsOf("$deliveryCharged"), 0] } },
              paidOnline: { $sum: centsOf("$paidOnline") },
              collected: { $sum: centsOf("$collected") },
              refunded: { $sum: centsOf("$refundedAmount") },
              outstanding: {
                $sum: {
                  $cond: [
                    { $and: ["$active", { $not: ["$delivered"] }] },
                    { $max: [0, { $subtract: [centsOf("$toCollect"), centsOf("$collected")] }] },
                    0,
                  ],
                },
              },
            },
          },
        ],
      },
    },
  ]);
  const expenseRows = await Expense.aggregate([
    {
      $match: {
        ...(allowed ? { business: { $in: allowed } } : {}),
        ...(Object.keys(created).length ? { date: created } : {}),
      },
    },
    { $group: { _id: "$business", amount: { $sum: centsOf("$amount") }, count: { $sum: 1 } } },
  ]);
  const [{ brands = [], refunds = [], costs = [], totals = [] } = {}] = rows;
  const money = (c) => Math.round(c) / 100;
  const by = (list) => new Map(list.map((r) => [r._id, r]));
  const [refundBy, costBy, expenseBy] = [by(refunds), by(costs), by(expenseRows)];
  const codes = [...new Set([...brands.map((b) => b._id), ...expenseRows.map((e) => e._id)])]
    .filter((c) => c && (!q.brand || c === q.brand) && (!allowed || allowed.includes(c)))
    .sort();
  const brandRows = codes.map((code) => {
    const b = brands.find((x) => x._id === code) || { orders: 0, booked: 0, delivered: 0 };
    const refund = refundBy.get(code) || { active: 0, delivered: 0 };
    const cost = costBy.get(code) || { cost: 0, costed: 0, lines: 0 };
    const expense = expenseBy.get(code) || { amount: 0, count: 0 };
    const deliveredRevenue = b.delivered - refund.delivered;
    return {
      brandCode: code,
      orders: b.orders,
      bookedRevenue: money(b.booked - refund.active),
      deliveredRevenue: money(deliveredRevenue),
      costOfGoods: money(cost.cost),
      costCoverage: cost.lines ? Math.round((cost.costed / cost.lines) * 100) / 100 : null,
      expenses: money(expense.amount),
      contribution: money(deliveredRevenue - cost.cost - expense.amount),
    };
  });
  const t = totals[0] || { orders: 0, activeOrders: 0, deliveredOrders: 0, deliveryCharged: 0, paidOnline: 0, collected: 0, refunded: 0, outstanding: 0 };
  res.json({
    currency: req.organization.currency,
    period: { from: q.from || null, to: q.to || null },
    orders: { total: t.orders, active: t.activeOrders, delivered: t.deliveredOrders },
    brands: brandRows,
    cash: {
      paidOnline: money(t.paidOnline),
      courierCollected: money(t.collected),
      refunded: money(t.refunded),
      net: money(t.paidOnline + t.collected - t.refunded),
      outstanding: money(t.outstanding),
    },
    deliveryCharged: money(t.deliveryCharged),
  });
});
