import mongoose from "mongoose";
import { z } from "zod";
import { types, milestones } from "../../../shared/platform.js";
import { assert } from "../errors.js";
import { owned, Brand, Role, Team } from "./store.js";
import { roles } from "../../../shared/platform.js";
export const id = z.string().regex(/^[0-9a-f]{24}$/);
export const name = z.string().trim().min(1).max(120);
export const money = z.number().int().nonnegative().max(1e10);
export const fields = z
  .array(z.object({ key: name, value: z.string().max(500) }).strict())
  .max(30)
  .default([]);
const ref = mongoose.Schema.Types.ObjectId;
export const Workflow = owned(
  "Workflow",
  {
    name: String,
    version: Number,
    description: String,
    types: [String],
    brandIds: [ref],
    stages: [Object],
  },
  [{ name: 1, version: 1 }],
);
export const Product = owned(
  "Product",
  {
    name: String,
    brandId: ref,
    description: String,
    kind: String,
    sku: String,
    price: Number,
    cost: Number,
    currency: String,
    images: [String],
    variants: [Object],
    fields: [Object],
    shipping: Boolean,
    workflowId: ref,
    subscription: Object,
    inventory: Object,
    components: [ref],
    active: Boolean,
  },
  [{ sku: 1 }],
);
const item = z
  .object({
    name,
    brandId: id,
    description: z.string().max(2000).optional(),
    kind: z.enum(types),
    sku: name.transform((s) => s.toUpperCase()),
    price: money,
    cost: money.optional(),
    images: z
      .array(z.string().url().startsWith("https://").max(1000))
      .max(10)
      .default([]),
    variants: z
      .array(z.object({ name, price: money }).strict())
      .max(50)
      .default([]),
    fields,
    shipping: z.boolean().optional(),
    workflowId: id.optional(),
    subscription: z
      .object({
        durationDays: z.number().int().min(1).max(36500),
        renewable: z.boolean(),
      })
      .strict()
      .optional(),
    inventory: z
      .object({ stock: z.number().int().nonnegative().safe() })
      .strict()
      .optional(),
    components: z.array(id).max(50).default([]),
    active: z.boolean().default(true),
  })
  .strict();
const workflow = z
  .object({
    name,
    description: z.string().max(1000).optional(),
    types: z.array(z.enum(types)).min(1),
    brandIds: z.array(id).default([]),
    stages: z
      .array(
        z
          .object({
            name,
            milestone: z.enum(milestones),
            next: z.array(name).max(30),
            roles: z.array(name).default([]),
            teamId: id.optional(),
            required: z.array(name).default([]),
            proof: z.boolean().default(false),
            approval: z.boolean().default(false),
            hours: z.number().int().positive().max(8760).optional(),
          })
          .strict(),
      )
      .min(2)
      .max(30),
  })
  .strict();
export function requireWorkflowModules(flow, check) {
  const features = {
    design: "design",
    production: "production",
    shipped: "delivery",
    delivered: "delivery",
    activated: "subscriptions",
  };
  for (const stage of flow.stages)
    if (features[stage.milestone]) check(features[stage.milestone]);
}
export function catalogRoutes(route) {
  route("get", "/workflows", null, ({ db, role }) => {
    assert(
      ["catalog", "fulfill", "settings"].some((p) =>
        role.permissions.includes(p),
      ),
      "Permission denied",
      403,
    );
    return db.list(Workflow);
  });
  route("post", "/workflows", "settings", async ({ db, log }, body) => {
    const data = workflow.parse(body);
    const names = new Set(data.stages.map((s) => s.name));
    assert(
      names.size === data.stages.length && data.stages[0].milestone === "new",
      "Start with New and use distinct stage names",
    );
    for (const brand of data.brandIds) await db.get(Brand, brand);
    for (const stage of data.stages) {
      assert(
        stage.next.every((n) => names.has(n)),
        "Unknown transition",
      );
      const terminal = ["delivered", "activated", "completed"].includes(
        stage.milestone,
      );
      assert(
        terminal === !stage.next.length,
        "Terminal milestones must end the workflow",
      );
      if (stage.teamId) await db.get(Team, stage.teamId);
      for (const role of stage.roles)
        assert(
          Object.hasOwn(roles, role) || (await db.one(Role, { name: role })),
          "Unknown role",
        );
    }
    const reachable = new Set(
      data.stages.filter((s) => !s.next.length).map((s) => s.name),
    );
    for (let i = 0; i < data.stages.length; i++)
      for (const stage of data.stages)
        if (stage.next.some((n) => reachable.has(n))) reachable.add(stage.name);
    assert(
      reachable.size === names.size,
      "Each stage needs a path to completion",
    );
    const last = await db
      .one(Workflow, { name: data.name })
      .sort({ version: -1 });
    const doc = await db.create(Workflow, {
      ...data,
      version: (last?.version || 0) + 1,
    });
    await log("workflow.published", doc._id);
    return doc;
  });
  route("get", "/products", "catalog", ({ db }) => db.list(Product));
  async function save({ db, log, organization, module }, body, params) {
    const data = item.parse(body);
    await db.get(Brand, data.brandId);
    if (data.kind === "subscription") module("subscriptions");
    assert(
      (data.kind === "subscription") === !!data.subscription,
      "Subscription settings must match product type",
    );
    if (data.inventory) module("inventory");
    const physical = ["physical", "customized", "bundle"].includes(data.kind);
    assert(
      physical || (!data.shipping && !data.inventory),
      "Shipping and inventory require physical goods",
    );
    data.shipping ??= physical;
    assert(
      (data.kind === "bundle") === data.components.length > 0,
      "Bundles require components",
    );
    for (const component of data.components)
      await db.get(Product, component, {
        kind: { $ne: "bundle" },
        active: true,
      });
    if (data.workflowId) {
      const flow = await db.get(Workflow, data.workflowId);
      if (data.active) requireWorkflowModules(flow, module);
      assert(
        flow.types.includes(data.kind) &&
          (!flow.brandIds.length ||
            flow.brandIds.some((b) => b.equals(data.brandId))),
        "Workflow does not apply",
      );
    }
    const values = { ...data, currency: organization.currency };
    let product;
    if (params.product) {
      product = await db.get(Product, id.parse(params.product));
      assert(data.kind === product.kind, "Cannot change product type");
      for (const key of Object.keys(item.shape)) product.set(key, values[key]);
      await product.save();
    } else product = await db.create(Product, values);
    await log("product.saved", product._id);
    return product;
  }
  route("post", "/products", "catalog.write", save);
  route("put", "/products/:product", "catalog.write", save);
}
