import { z } from "zod";
import { owned, Brand } from "./store.js";
import { name, id, money } from "./catalog.js";
import { Order } from "./orders.js";
import { assert } from "../errors.js";
import mongoose from "mongoose";
const Expense = owned(
  "Expense",
  {
    title: String,
    amount: Number,
    brandId: mongoose.Schema.Types.ObjectId,
    createdBy: mongoose.Schema.Types.ObjectId,
    key: String,
  },
  [{ key: 1 }],
);
function requireFinance(ctx) {
  assert(ctx.role.scope === "organization", "Organization scope required", 403);
}
export function financeRoutes(route) {
  route("get", "/expenses", "finance", (ctx) => {
    requireFinance(ctx);
    return ctx.db.list(Expense);
  });
  route("post", "/expenses", "finance", async (ctx, body) => {
    requireFinance(ctx);
    const data = z
      .object({
        key: name,
        title: name,
        amount: money.positive(),
        brandId: id.optional(),
      })
      .strict()
      .parse(body);
    if (data.brandId) await ctx.db.get(Brand, data.brandId);
    const expense = await ctx.db.create(Expense, {
      ...data,
      createdBy: ctx.member._id,
    });
    await ctx.log("expense.created", expense._id);
    return expense;
  });
  route("get", "/finance", "finance", async (ctx) => {
    requireFinance(ctx);
    const summary = {
      currency: ctx.organization.currency,
      completedRevenue: 0,
      completedRefunds: 0,
      shippingCharged: 0,
      received: 0,
      refunded: 0,
      outstanding: 0,
      productCosts: 0,
      expenses: 0,
      missingCosts: 0,
    };
    const rows = ctx.db
      .list(Order, {
        confirmationStatus: "confirmed",
        commercialStatus: { $ne: "cancelled" },
      })
      .lean()
      .cursor();
    for await (const o of rows) {
      summary.received += o.paid;
      summary.refunded += o.refunded;
      summary.outstanding += o.pricing.total - o.paid;
      if (o.commercialStatus !== "completed") continue;
      summary.completedRevenue += o.pricing.subtotal;
      summary.shippingCharged += o.pricing.shipping;
      summary.completedRefunds += o.refunded;
      for (const item of o.items) {
        if (item.product.cost == null) summary.missingCosts++;
        else summary.productCosts += item.product.cost * item.quantity;
      }
    }
    const [expense] = await ctx.db.aggregate(Expense, [
      { $group: { _id: null, total: { $sum: "$amount" } } },
    ]);
    summary.expenses = expense?.total || 0;
    summary.netCollected = summary.received - summary.refunded;
    if (!summary.missingCosts)
      summary.operatingResult =
        summary.completedRevenue +
        summary.shippingCharged -
        summary.completedRefunds -
        summary.productCosts -
        summary.expenses;
    assert(
      Object.values(summary).every(
        (v) => typeof v === "string" || Number.isSafeInteger(v),
      ),
      "Report exceeds monetary range",
      422,
    );
    return summary;
  });
}
