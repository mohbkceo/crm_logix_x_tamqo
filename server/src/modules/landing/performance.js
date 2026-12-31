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
          // Paid on an external website and still valid.
          paid: { $and: [{ $eq: ["$acquisition.channel", "EXTERNAL_CHECKOUT"] }, { $not: [{ $in: ["$status", ["CANCELLED", "RETURNING", "RETURNED"]] }] }] },
          external: { $eq: ["$acquisition.channel", "EXTERNAL_CHECKOUT"] },
          lead: { $eq: ["$acquisition.intent", "LEAD"] },
          cancelled: { $or: [{ $eq: ["$status", "CANCELLED"] }, { $in: ["$confirmation.status", ["CANCELLED", "DUPLICATE", "WRONG_NUMBER"]] }] },
          rejected: { $in: ["$confirmation.status", ["CANCELLED", "DUPLICATE", "WRONG_NUMBER"]] },
          value: { $ifNull: ["$confirmation.verifiedValue", "$totalOrderValue"] },
          productRevenue: 1,
          totalOrderValue: 1,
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
          submitted: { $sum: { $cond: ["$lead", 0, 1] } },
          leads: { $sum: { $cond: ["$lead", 1, 0] } },
          external: { $sum: { $cond: ["$external", 1, 0] } },
          paid: { $sum: { $cond: ["$paid", 1, 0] } },
          cancelled: { $sum: { $cond: ["$cancelled", 1, 0] } },
          paidValue: { $sum: { $cond: ["$paid", { $subtract: ["$totalOrderValue", "$refunded"] }, 0] } },
          confirmed: { $sum: { $cond: ["$confirmed", 1, 0] } },
          delivered: { $sum: { $cond: ["$delivered", 1, 0] } },
          returned: { $sum: { $cond: ["$returned", 1, 0] } },
          rejected: { $sum: { $cond: ["$rejected", 1, 0] } },
          confirmedValue: { $sum: { $cond: ["$confirmed", "$value", 0] } },
          // A paid order counts once: when it is paid, not again at delivery.
          deliveredRevenue: { $sum: { $cond: [{ $or: ["$delivered", "$paid"] }, { $subtract: ["$productRevenue", "$refunded"] }, 0] } },
          realized: { $sum: { $cond: [{ $or: ["$delivered", "$paid"] }, 1, 0] } },
          deliveredCost: { $sum: { $cond: [{ $or: ["$delivered", "$paid"] }, "$cost", 0] } },
          deliveredCostUnknown: { $sum: { $cond: [{ $and: [{ $or: ["$delivered", "$paid"] }, { $not: ["$costKnown"] }] }, 1, 0] } },
          matches: { $push: "$match" },
        },
      },
    ]),
    LandingVisitDaily.aggregate([
      { $match: { landingPageId: { $in: ids }, day: { $gte: dateKey(period.start), $lte: dateKey(new Date(+period.end - 1)) } } },
      { $group: { _id: "$landingPageId", visits: { $sum: "$visits" }, checkoutStarts: { $sum: "$checkoutStarts" }, sessions: { $sum: "$sessions" }, productViews: { $sum: "$productViews" } } },
    ]),
    includeSpend ? pageSpend(pages, period) : Promise.resolve({}),
  ]);
  return Object.fromEntries(
    pages.map((page) => {
      const id = String(page._id);
      const o = orders.find((r) => String(r._id) === id) || {};
      const counted = visits.find((r) => String(r._id) === id);
      const v = counted || {};
      const external = page.kind === "EXTERNAL";
      // The ERP does not serve external pages: without reported statistics
      // their traffic is unknown, not zero.
      const measured = !external || Boolean(counted);
      const s = spend[id] || { state: "NOT_ASSOCIATED", spend: 0, unattributed: 0 };
      const submitted = o.submitted || 0;
      const leads = o.leads || 0;
      const requests = submitted + leads;
      const won = (o.confirmed || 0) + (o.paid || 0);
      const spendKnown = s.state === "MEASURED" && (!s.currency || s.currency === "DZD");
      const attribution = {};
      for (const m of o.matches || []) attribution[m] = (attribution[m] || 0) + 1;
      return [
        id,
        {
          visits: measured ? v.visits || 0 : null,
          sessions: external && measured ? v.sessions || 0 : null,
          productViews: external && measured ? v.productViews || 0 : null,
          checkoutStarts: measured ? v.checkoutStarts || 0 : null,
          leads,
          submitted,
          paid: o.paid || 0,
          paidValue: o.paidValue || 0,
          cancelled: o.cancelled || 0,
          confirmed: o.confirmed || 0,
          delivered: o.delivered || 0,
          returned: o.returned || 0,
          rejected: o.rejected || 0,
          conversionRate: ratio(requests, v.visits || 0),
          checkoutRate: ratio(v.checkoutStarts || 0, v.visits || 0),
          // Orders paid online need no confirmation.
          confirmationRate: ratio(o.confirmed || 0, requests - (o.external || 0)),
          deliveryRate: ratio(o.delivered || 0, won),
          confirmedValue: o.confirmedValue || 0,
          revenue: o.deliveredRevenue || 0,
          spend: { state: s.state, amount: s.spend, currency: s.currency, unattributed: s.unattributed },
          costPerSubmitted: spendKnown ? div(s.spend, submitted) : null,
          costPerConfirmed: spendKnown ? div(s.spend, won) : null,
          roas: spendKnown ? div(o.deliveredRevenue || 0, s.spend) : null,
          confirmedRoas: spendKnown ? div((o.confirmedValue || 0) + (o.paidValue || 0), s.spend) : null,
          // Delivered revenue − cost of goods − ad spend, only when every
          // delivered item has a recorded cost and the spend is measured.
          contribution:
            spendKnown && (o.realized || 0) > 0 && !o.deliveredCostUnknown
              ? Math.round(((o.deliveredRevenue || 0) - (o.deliveredCost || 0) - s.spend) * 100) / 100
              : null,
          attribution,
          visitsMeasuredSince: external
            ? measured ? "Visits are reported by the website's server." : "The website does not report its visits yet."
            : "Visits are counted by the ERP from the page loads it serves (crawlers excluded).",
        },
      ];
    }),
  );
}
