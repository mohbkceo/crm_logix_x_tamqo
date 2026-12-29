import XLSX from "xlsx";
import PDFDocument from "pdfkit";
import { Order } from "../../../models/index.js";
import { TrackingEvent } from "../../../models/tracking.js";
import { can, P, analyticsScope } from "../../../authorization.js";
import { assert } from "../../../errors.js";
import { dateKey, reportingRange } from "../../../domain/period.js";
import { summarize, average } from "../../analyticsService.js";
import { trackingScope } from "../../trackingService.js";
import { autoOrderScope } from "../../autoOrderService.js";
import { rights } from "./telegramScope.js";
import { formatMoney, totalQuantity } from "./telegramOrderFormatter.js";

export const periods = {
  today: "Today",
  yesterday: "Yesterday",
  "7d": "Last 7 days",
  month: "This month",
  lastMonth: "Last month",
  custom: "Custom dates",
};
export async function personalReport(user, query, now = new Date()) {
  const { start, end } = reportingRange(query, now),
    range = { $gte: start, $lt: end };
  const { reports, track, auto } = rights(user);
  assert(reports || track || auto, "Report access denied.", 403);
  const rows = [];
  if (reports) {
    const orders = await Order.find({
      ...analyticsScope(user),
      "createdBy.userId": user._id,
      createdAt: range,
    })
      .select("-originalData -images -customer -acquisition")
      .lean();
    const m = summarize(orders, "ALL");
    const products = new Map();
    for (const o of orders)
      for (const item of o.items)
        products.set(item.name, (products.get(item.name) || 0) + item.quantity);
    rows.push(
      ["Orders I created", m.totalOrders],
      ["Confirmed", m.confirmedOrders],
      ["Awaiting confirmation", m.ordersAwaitingConfirmation],
      ["Cancelled", m.cancelledOrders],
      ["Delivered", m.deliveredOrders],
      ["Returned", m.returnedOrders],
      ["Confirmation rate", m.confirmationRate + "%"],
      ["Delivery success", m.deliverySuccessRate + "%"],
      [
        "Order value incl. delivery",
        formatMoney(orders.reduce((s, o) => s + o.totalOrderValue, 0)),
      ],
      ["Gross sales", formatMoney(m.grossSales)],
      ["Net sales", formatMoney(m.netSales)],
      ["Units ordered", m.totalUnitsOrdered],
      ...[...products]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([name, n]) => ["Top · " + name, n]),
    );
  }
  if (auto) {
    const [actions, scheduled] = await Promise.all([
      Order.aggregate([
        {
          $match: {
            ...autoOrderScope(user),
            "confirmation.history": {
              $elemMatch: { "actor.userId": user._id, at: range },
            },
          },
        },
        { $unwind: "$confirmation.history" },
        {
          $match: {
            "confirmation.history.actor.userId": user._id,
            "confirmation.history.at": range,
            "confirmation.history.via": { $ne: "SYSTEM" },
          },
        },
        { $group: { _id: "$confirmation.history.status", n: { $sum: 1 } } },
      ]),
      Order.countDocuments({
        ...autoOrderScope(user),
        confirmationHold: true,
        "confirmation.status": "CALLBACK",
        "confirmation.callbackAt": range,
        "confirmation.assignee.userId": user._id,
      }),
    ]);
    const count = (code) => actions.find((a) => a._id === code)?.n || 0;
    rows.push(
      ["My phone confirmations", count("CONFIRMED")],
      ["No answer", count("NO_ANSWER")],
      ["Callbacks requested", count("CALLBACK")],
      ["Callbacks assigned for period", scheduled],
      ["Cancelled by phone", count("CANCELLED")],
    );
  }
  if (track) {
    const scope = { ...trackingScope(user), deletedAt: { $exists: false } };
    const assigned = {
      $or: [
        { "tracking.designerId": user._id },
        { "tracking.productionId": user._id },
      ],
    };
    const events = await TrackingEvent.aggregate([
      { $match: { "actor.userId": user._id, at: range } },
      {
        $lookup: {
          from: Order.collection.name,
          localField: "orderId",
          foreignField: "_id",
          pipeline: [
            { $match: scope },
            { $project: { createdAt: 1, "items.quantity": 1 } },
          ],
          as: "order",
        },
      },
      { $unwind: "$order" },
      { $project: { order: 1, newStage: 1, kind: 1, at: 1, previousStage: 1 } },
    ]);
    const stage = (target) =>
      events.filter(
        (e) => e.kind === "TRACKING_STAGE_CHANGED" && e.newStage === target,
      );
    const designs = stage("AT_PRODUCTION").filter(
        (e) => e.previousStage === "PREPARING",
      ),
      ready = stage("READY_TO_SHIP");
    const current = await Order.find({ ...scope, $or: assigned.$or })
      .select("tracking")
      .lean();
    rows.push(
      ["My moves into production", designs.length],
      ["Returned for corrections", stage("PREPARING").length],
      [
        "Avg. creation to production",
        designs.length
          ? average(designs.map((e) => (e.at - e.order.createdAt) / 3600000)) +
            " h"
          : "—",
      ],
      ["Marked ready", ready.length],
      [
        "Units marked ready",
        ready.reduce((sum, e) => sum + totalQuantity(e.order), 0),
      ],
      [
        "Issues I reported",
        events.filter((e) => e.kind === "TRACKING_ISSUE_CREATED").length,
      ],
      ["Assigned to me now", current.length],
      [
        "Pending designs now",
        current.filter((o) => o.tracking.stage === "PREPARING").length,
      ],
      [
        "At production now",
        current.filter((o) => o.tracking.stage === "AT_PRODUCTION").length,
      ],
      [
        "In production 4+ days",
        current.filter(
          (o) =>
            o.tracking.stage === "AT_PRODUCTION" &&
            now - o.tracking.stageEnteredAt >= 4 * 86400000,
        ).length,
      ],
    );
    if (can(user, P["tracking.issue"].view))
      rows.push([
        "Assigned open issues now",
        current.reduce((s, o) => s + (o.tracking.openIssues || 0), 0),
      ]);
  }
  return {
    title: dateKey(start) + " – " + dateKey(new Date(+end - 1)) + " · Algiers",
    rows,
  };
}

export async function exportReport(user, report, format) {
  assert(can(user, P.analytics.export), "Export permission required.", 403);
  if (format === "xlsx") {
    const workbook = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([[report.title], ...report.rows]);
    sheet["!cols"] = [{ wch: 42 }, { wch: 22 }];
    XLSX.utils.book_append_sheet(workbook, sheet, "Activity");
    return {
      buffer: XLSX.write(workbook, { bookType: "xlsx", type: "buffer" }),
      filename: "activity.xlsx",
      mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    };
  }
  const pdf = new PDFDocument({ size: "A4", margin: 44 });
  const chunks = [];
  const buffer = new Promise((resolve, reject) => {
    pdf.on("data", (chunk) => chunks.push(chunk));
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);
  });
  pdf
    .fontSize(21)
    .text("Personal activity")
    .fontSize(12)
    .text(report.title)
    .moveDown();
  for (const [name, value] of report.rows) {
    if (pdf.y > 760) pdf.addPage();
    const y = pdf.y;
    pdf
      .fontSize(11)
      .text(name, 44, y, { width: 340, ellipsis: true, height: 16 })
      .text(String(value), 390, y, { width: 152, align: "right" });
    pdf.y = y + 19;
  }
  pdf.end();
  return {
    buffer: await buffer,
    filename: "activity.pdf",
    mime: "application/pdf",
  };
}
