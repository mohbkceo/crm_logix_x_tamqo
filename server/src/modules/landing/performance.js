import { Order } from "../../models/index.js";
import { dateKey } from "../../domain/period.js";
import { LandingVisitDaily } from "./models.js";
import { pageSpend } from "./metaAssets.js";

// Landing page performance from recorded data only. Every figure carries
// its basis; anything the ERP cannot measure is reported as unavailable,
// never estimated from another page.
const ratio = (a, b) => (b > 0 ? Math.round((a / b) * 10000) / 100 : null);
const div = (a, b) => (b > 0 ? Math.round((a / b) * 100) / 100 : null);

export async function performanceFor(pages, period, { includeSpend = true } = {}) {
  const ids = pages.map((p) => p._id);
  const [orders, visits, spend] = await Promise.all([
    Order.aggregate([
      {
        $match: {
          "acquisition.landingPageId": { $in: ids },
          createdAt: { $gte: period.start, $lt: period.end },
          deletedAt: { $exists: false },
        },
      },
      {
        $project: {
          page: "$acquisition.landingPageId",
          confirmed: { $eq: ["$confirmation.status", "CONFIRMED"] },
          delivered: { $eq: ["$status", "DELIVERED"] },
          returned: { $in: ["$status", ["RETURNING", "RETURNED"]] },
          rejected: { $in: ["$confirmation.status", ["CANCELLED", "DUPLICATE", "WRONG_NUMBER"]] },
          value: { $ifNull: ["$confirmation.verifiedValue", "$totalOrderValue"] },
          productRevenue: 1,
          refunded: { $ifNull: ["$refundedAmount", 0] },
          match: { $ifNull: ["$acquisition.attributionMatch", "BEFORE_TRACKING"] },
          cost: {
            $sum: {
              $map: { input: "$items", as: "i", in: { $multiply: [{ $ifNull: ["$$i.unitCost", null] }, "$$i.quantity"] } },
            },
          },
          costKnown: {
            $allElementsTrue: [{ $map: { input: "$items", as: "i", in: { $ne: [{ $type: "$$i.unitCost" }, "missing"] } } }],
          },
        },
      },
      {
        $group: {
          _id: "$page",
          submitted: { $sum: 1 },
          confirmed: { $sum: { $cond: ["$confirmed", 1, 0] } },
          delivered: { $sum: { $cond: ["$delivered", 1, 0] } },
          returned: { $sum: { $cond: ["$returned", 1, 0] } },
          rejected: { $sum: { $cond: ["$rejected", 1, 0] } },
          confirmedValue: { $sum: { $cond: ["$confirmed", "$value", 0] } },
          deliveredRevenue: { $sum: { $cond: ["$delivered", { $subtract: ["$productRevenue", "$refunded"] }, 0] } },
          deliveredCost: { $sum: { $cond: ["$delivered", "$cost", 0] } },
          deliveredCostUnknown: { $sum: { $cond: [{ $and: ["$delivered", { $not: ["$costKnown"] }] }, 1, 0] } },
          matches: { $push: "$match" },
        },
      },
    ]),
    LandingVisitDaily.aggregate([
      { $match: { landingPageId: { $in: ids }, day: { $gte: dateKey(period.start), $lte: dateKey(new Date(+period.end - 1)) } } },
      { $group: { _id: "$landingPageId", visits: { $sum: "$visits" }, checkoutStarts: { $sum: "$checkoutStarts" } } },
    ]),
    includeSpend ? pageSpend(pages, period) : Promise.resolve({}),
  ]);
  return Object.fromEntries(
    pages.map((page) => {
      const id = String(page._id);
      const o = orders.find((r) => String(r._id) === id) || {};
      const v = visits.find((r) => String(r._id) === id) || {};
      const s = spend[id] || { state: "NOT_ASSOCIATED", spend: 0, unattributed: 0 };
      const submitted = o.submitted || 0;
      const spendKnown = s.state === "MEASURED" && (!s.currency || s.currency === "DZD");
      const attribution = {};
      for (const m of o.matches || []) attribution[m] = (attribution[m] || 0) + 1;
      return [
        id,
        {
          visits: v.visits || 0,
          checkoutStarts: v.checkoutStarts || 0,
          submitted,
          confirmed: o.confirmed || 0,
          delivered: o.delivered || 0,
          returned: o.returned || 0,
          rejected: o.rejected || 0,
          conversionRate: ratio(submitted, v.visits || 0),
          checkoutRate: ratio(v.checkoutStarts || 0, v.visits || 0),
          confirmationRate: ratio(o.confirmed || 0, submitted),
          deliveryRate: ratio(o.delivered || 0, o.confirmed || 0),
          confirmedValue: o.confirmedValue || 0,
          revenue: o.deliveredRevenue || 0,
          spend: { state: s.state, amount: s.spend, currency: s.currency, unattributed: s.unattributed },
          costPerSubmitted: spendKnown ? div(s.spend, submitted) : null,
          costPerConfirmed: spendKnown ? div(s.spend, o.confirmed || 0) : null,
          roas: spendKnown ? div(o.deliveredRevenue || 0, s.spend) : null,
          confirmedRoas: spendKnown ? div(o.confirmedValue || 0, s.spend) : null,
          // Delivered revenue − cost of goods − ad spend, only when every
          // delivered item has a recorded cost and the spend is measured.
          contribution:
            spendKnown && (o.delivered || 0) > 0 && !o.deliveredCostUnknown
              ? Math.round(((o.deliveredRevenue || 0) - (o.deliveredCost || 0) - s.spend) * 100) / 100
              : null,
          attribution,
          visitsMeasuredSince: "Visits are counted by the ERP from the page loads it serves (crawlers excluded).",
        },
      ];
    }),
  );
}
