import { enqueue } from "./automations.js";
import mongoose from "mongoose";
import { z } from "zod";
import { randomUUID, createHash } from "node:crypto";
import { assert } from "../errors.js";
import { Member, owned } from "./store.js";
import {
  Product,
  Workflow,
  requireWorkflowModules,
  id,
  name,
  fields,
  money,
} from "./catalog.js";
const ref = mongoose.Schema.Types.ObjectId;
export const Channel = owned(
  "Channel",
  {
    name: String,
    kind: String,
    confirmation: Boolean,
    mappings: [Object],
    keyHash: { type: String, select: false, unique: true, sparse: true },
    active: Boolean,
  },
  [{ name: 1 }],
);
export const Customer = owned(
  "Customer",
  { name: String, normalizedPhone: String },
  [{ normalizedPhone: 1 }],
);
export const Order = owned(
  "Order",
  {
    orderNumber: String,
    key: String,
    digest: String,
    customerId: ref,
    customer: Object,
    salesChannelId: ref,
    source: String,
    items: [Object],
    currency: String,
    pricing: Object,
    commercialStatus: String,
    confirmationStatus: String,
    paymentStatus: String,
    fulfillmentStatus: String,
    shipmentStatus: String,
    attribution: [Object],
    revenueAllocations: [Object],
    assignedMembers: [ref],
    teamId: ref,
    fields: [Object],
    createdBy: ref,
    paid: Number,
    refunded: Number,
    transactions: [Object],
    address: String,
  },
  [{ orderNumber: 1 }, { key: 1 }],
);
export const Event = owned("Event", {
  type: String,
  resourceId: ref,
  source: String,
});
const intake = z
  .object({
    key: name,
    customer: z
      .object({ name, phone: z.string().regex(/^\+?[0-9]{6,15}$/) })
      .strict(),
    salesChannelId: id.optional(),
    items: z
      .array(
        z
          .object({
            productId: id,
            variant: name.optional(),
            quantity: z.number().int().min(1).max(1000),
          })
          .strict(),
      )
      .min(1)
      .max(50),
    shipping: money.default(0),
    address: z.string().trim().min(1).max(500).optional(),
    attribution: fields,
    fields,
    assignedMembers: z.array(id).max(20).default([]),
  })
  .strict();
function scope({ member, role }) {
  switch (role.scope) {
    case "organization":
      return {};
    case "brand":
      // Mixed orders require access to every line.
      return {
        items: {
          $not: { $elemMatch: { "product.brandId": { $nin: role.brandIds } } },
        },
      };
    case "assigned":
      return { assignedMembers: member._id };
    case "team":
      assert(member.teamId, "Team required", 403);
      return { teamId: member.teamId };
    default:
      return { createdBy: member._id };
  }
}
export async function emit(ctx, type, resourceId, source) {
  const event = await ctx.db.create(Event, { type, resourceId, source });
  await enqueue(ctx, event);
  await ctx.log(type, resourceId);
}
export async function createOrder(ctx, raw, channel) {
  const { db, member, organization, module } = ctx;
  const data = intake.parse(raw);
  if (!channel && data.salesChannelId)
    channel = await db.get(Channel, data.salesChannelId, {
      active: true,
      kind: { $in: ["manual", "direct", "import"] },
    });
  const key = JSON.stringify([channel?._id ?? member._id, data.key]);
  const digest = createHash("sha256")
    .update(JSON.stringify(data))
    .digest("hex");
  const previous = await db.one(Order, { key, ...(member ? scope(ctx) : {}) });
  if (previous) {
    assert(previous.digest === digest, "Key already used", 409);
    return previous;
  }
  const hold = channel?.confirmation ?? ctx.enabled.includes("confirmation");
  if (hold) module("confirmation");
  for (const assigned of data.assignedMembers)
    await db.get(Member, assigned, { disabled: { $ne: true } });
  if (ctx.role?.scope === "assigned")
    assert(
      data.assignedMembers.includes(String(member._id)),
      "Assign yourself",
      403,
    );
  const items = [],
    byBrand = new Map();
  let subtotal = 0;
  for (const line of data.items) {
    const product = await db.get(Product, line.productId, { active: true });
    if (product.kind === "subscription") module("subscriptions");
    const variant = product.variants.find((v) => v.name === line.variant);
    assert(
      product.variants.length ? variant : !line.variant,
      "Select a valid variant",
    );
    const unitPrice = variant?.price ?? product.price;
    const amount = unitPrice * line.quantity;
    const brand = String(product.brandId);
    byBrand.set(brand, (byBrand.get(brand) || 0) + amount);
    subtotal += amount;
    const flow =
      product.workflowId && (await db.get(Workflow, product.workflowId));
    if (ctx.role?.scope === "brand")
      assert(
        ctx.role.brandIds.some((b) => b.equals(product.brandId)),
        "Brand access denied",
        403,
      );
    if (flow) requireWorkflowModules(flow, module);
    const snapshot = product.toObject();
    items.push({
      product: snapshot,
      variant: line.variant,
      quantity: line.quantity,
      unitPrice,
      amount,
      workflowVersion: flow?.version,
      stage: flow?.stages[0].name,
      history: [],
      fulfillment: "pending",
      activation: product.subscription ? "pending" : undefined,
      productionStatus: product.kind === "customized" ? "pending" : undefined,
    });
    if (product.inventory) {
      module("inventory");
      assert(
        product.inventory.stock >= line.quantity,
        "Insufficient stock",
        409,
      );
      product.inventory.stock -= line.quantity;
      product.markModified("inventory");
      await product.save();
    }
  }
  if (byBrand.size > 1) module("partnerships");
  const shipping = items.some((i) => i.product.shipping);
  assert(
    shipping ? data.address : data.shipping === 0,
    "Check shipping details",
  );
  const total = subtotal + data.shipping;
  assert(Number.isSafeInteger(total), "Order exceeds safe monetary range");
  const normalizedPhone = data.customer.phone.replace(/^\+/, "");
  let customer = await db.one(Customer, { normalizedPhone });
  if (!customer) {
    customer = await db.create(Customer, {
      normalizedPhone,
      name: data.customer.name,
    });
    await emit(ctx, "customer.created", customer._id, channel?.kind);
  }
  const order = await db.create(Order, {
    key,
    digest,
    orderNumber: randomUUID(),
    customerId: customer._id,
    customer: data.customer,
    salesChannelId: channel?._id,
    source: channel?.kind || "manual",
    items,
    currency: organization.currency,
    pricing: { subtotal, shipping: data.shipping, total },
    commercialStatus: hold ? "lead" : "open",
    confirmationStatus: hold ? "pending" : "confirmed",
    paymentStatus: total ? "unpaid" : "paid",
    fulfillmentStatus: "pending",
    shipmentStatus: shipping ? "pending" : "unnecessary",
    attribution: data.attribution,
    fields: data.fields,
    assignedMembers: data.assignedMembers,
    teamId: member?.teamId,
    createdBy: member?._id,
    paid: 0,
    refunded: 0,
    address: data.address,
    revenueAllocations: Array.from(byBrand, ([brandId, amount]) => ({
      brandId,
      amount,
    })),
  });
  await emit(ctx, "order.created", order._id, order.source);
  if (!hold) await emit(ctx, "order.confirmed", order._id, order.source);
  return order;
}
const change = z
  .object({
    revision: z.number().int().min(0),
    action: z.enum(["confirm", "cancel", "advance", "pay", "refund", "assign"]),
    assignedMembers: z.array(id).max(20).optional(),
    amount: money.optional(),
    method: z.enum(["cash", "online", "cod"]).optional(),
    index: z.number().int().min(0).default(0),
    target: name.optional(),
    fields,
    proof: z.string().url().startsWith("https://").max(1000).optional(),
    approved: z.boolean().optional(),
  })
  .strict();
async function advance(ctx, order, data) {
  const item = order.items[data.index];
  assert(item && item.fulfillment !== "completed", "Item unavailable", 409);
  let milestone = "completed";
  if (item.product.workflowId) {
    const flow = await ctx.db.get(Workflow, item.product.workflowId, {
      version: item.workflowVersion,
    });
    const current = flow.stages.find((s) => s.name === item.stage);
    const next = flow.stages.find((s) => s.name === data.target);
    assert(next && current.next.includes(next.name), "Transition unavailable");
    assert(
      !next.roles.length || next.roles.includes(ctx.member.role),
      "Role required",
      403,
    );
    assert(
      !next.teamId || ctx.member.teamId?.equals(next.teamId),
      "Team required",
      403,
    );
    assert(
      next.required.every((k) =>
        data.fields.some((f) => f.key === k && f.value.trim()),
      ),
      "Missing required information",
    );
    assert(!next.proof || data.proof, "Proof required");
    if (next.approval) {
      ctx.check("confirm");
      assert(data.approved, "Approval required");
    }
    item.stage = next.name;
    milestone = next.milestone;
    item.dueAt = next.hours
      ? new Date(Date.now() + 3600000 * next.hours)
      : null;
  }
  const publish = (type) => emit(ctx, type, order._id, order.source);
  if (["design", "production", "ready"].includes(milestone))
    item.productionStatus = milestone;
  if (milestone === "shipped") {
    order.shipmentStatus = "shipped";
    await publish("shipment.created");
  }
  if (["delivered", "completed", "activated"].includes(milestone)) {
    if (item.product.subscription) {
      ctx.module("subscriptions");
      assert(order.paymentStatus === "paid", "Verify payment first", 409);
      item.activation = "active";
      item.expiresAt = new Date(
        Date.now() + item.product.subscription.durationDays * 86400000,
      );
      await publish("subscription.activated");
    }
    item.fulfillment = "completed";
  }
  item.history.push({
    milestone,
    stage: item.stage,
    actor: ctx.member._id,
    at: new Date(),
    fields: data.fields,
    proof: data.proof,
    approved: data.approved,
  });
  order.markModified("items");
  await publish("workflow.stage.changed");
  if (order.items.every((i) => i.fulfillment === "completed")) {
    order.fulfillmentStatus = "completed";
    order.commercialStatus = "completed";
    if (order.shipmentStatus !== "unnecessary") {
      order.shipmentStatus = "delivered";
      await publish("shipment.delivered");
    }
    await publish("fulfillment.completed");
  } else order.fulfillmentStatus = "in progress";
}
export function orderRoutes(route) {
  route("get", "/orders", "orders", (ctx) => ctx.db.list(Order, scope(ctx)));
  route("get", "/orders/:order", "orders", (ctx, _, params) =>
    ctx.db.get(Order, id.parse(params.order), scope(ctx)),
  );
  route("post", "/orders", "orders.write", (ctx, body) => {
    ctx.check("orders");
    return createOrder(ctx, body);
  });
  route("get", "/customers", "orders", (ctx) => {
    assert(
      ctx.role.scope === "organization",
      "Organization scope required",
      403,
    );
    return ctx.db.list(Customer);
  });
  route("post", "/orders/:order", "orders", async (ctx, body, params) => {
    const data = change.parse(body);
    const order = await ctx.db.get(Order, id.parse(params.order), scope(ctx));
    assert(
      data.revision === order.__v && order.commercialStatus !== "cancelled",
      "Order changed",
      409,
    );
    const publish = (type) => emit(ctx, type, order._id, order.source);
    switch (data.action) {
      case "assign":
        ctx.check("orders.write");
        assert(
          ctx.role.scope === "organization",
          "Organization scope required",
          403,
        );
        assert(data.assignedMembers, "Select members");
        for (const assigned of data.assignedMembers)
          await ctx.db.get(Member, assigned, { disabled: { $ne: true } });
        order.assignedMembers = data.assignedMembers;
        await ctx.log("order.assigned", order._id);
        break;
      case "confirm":
        ctx.module("confirmation");
        ctx.check("confirm");
        assert(
          order.confirmationStatus === "pending",
          "Already confirmed",
          409,
        );
        order.confirmationStatus = "confirmed";
        order.commercialStatus = "open";
        await publish("order.confirmed");
        break;
      case "cancel":
        ctx.check("orders.write");
        assert(
          order.fulfillmentStatus === "pending" &&
            order.paid === order.refunded,
          "Refund or resolve fulfillment before cancellation",
          409,
        );
        for (const item of order.items)
          if (item.product.inventory) {
            const product = await ctx.db.get(Product, item.product._id);
            assert(product.inventory, "Inventory unavailable", 409);
            product.inventory.stock += item.quantity;
            product.markModified("inventory");
            await product.save();
          }
        order.commercialStatus = "cancelled";
        await publish("order.cancelled");
        break;
      case "advance":
        ctx.check("fulfill");
        assert(order.commercialStatus === "open", "Confirm first", 409);
        await advance(ctx, order, data);
        break;
      case "pay":
      case "refund": {
        ctx.check("finance");
        assert(
          data.amount &&
            data.method &&
            order.confirmationStatus === "confirmed",
          "Check amount, method and confirmation",
        );
        if (data.action === "pay") {
          assert(
            order.paid + data.amount <= order.pricing.total && !order.refunded,
            "Invalid payment",
          );
          order.paid += data.amount;
          order.paymentStatus =
            order.paid === order.pricing.total ? "paid" : "partial";
          await publish("payment.received");
        } else {
          assert(order.refunded + data.amount <= order.paid, "Invalid refund");
          order.refunded += data.amount;
          order.paymentStatus =
            order.refunded === order.paid ? "refunded" : "partially refunded";
          await publish("order.refunded");
        }
        order.transactions.push({
          action: data.action,
          method: data.method,
          amount: data.amount,
          actor: ctx.member._id,
          at: new Date(),
        });
        break;
      }
    }
    await order.save();
    return order;
  });
}
