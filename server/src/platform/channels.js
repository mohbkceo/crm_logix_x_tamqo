import { z } from "zod";
import mongoose from "mongoose";
import { randomBytes, createHash } from "node:crypto";
import { Channel, createOrder, Order } from "./orders.js";
import { Product, name, id, money } from "./catalog.js";
import { Organization, store, Activity, guardWrite } from "./store.js";
import { Job, automationRoutes } from "./automations.js";
import { assert } from "../errors.js";
import { channelTypes, modules } from "../../../shared/platform.js";
const hash = (key) => createHash("sha256").update(key).digest("hex");
export async function intake(req, res) {
  const key = req.get("Authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  assert(key, "Invalid channel", 401);
  const data = z
    .object({
      key: name,
      customer: z.object({ name, phone: z.string() }),
      items: z
        .array(
          z
            .object({ code: name, quantity: z.number().int().positive() })
            .strict(),
        )
        .min(1)
        .max(50),
      address: z.string().optional(),
      total: money,
      currency: z.string(),
      attribution: z.array(z.object({ key: name, value: name })).optional(),
    })
    .strict()
    .parse(req.body);
  const receipt = await mongoose.connection.transaction(async (session) => {
    const channel = await Channel.findOne({
      keyHash: hash(key),
      active: true,
    }).session(session);
    assert(channel, "Invalid channel", 401);
    const organization = await Organization.findOne({
      _id: channel.organizationId,
      legacy: { $ne: true },
      status: "active",
    }).session(session);
    assert(organization, "Unavailable", 403);
    await guardWrite(organization, session);
    const enabled = organization.modules.filter((m) =>
      organization.entitlements.includes(m),
    );
    const db = store(organization._id, session);
    const ctx = {
      organization,
      db,
      enabled,
      module: (m) => assert(enabled.includes(m), "Unavailable", 403),
      log: (action, resourceId) => db.create(Activity, { action, resourceId }),
    };
    const items = data.items.map(({ code, quantity }) => {
      const mapping = channel.mappings.find((m) => m.code === code);
      assert(mapping, "Unknown item");
      return {
        productId: mapping.productId,
        variant: mapping.variant,
        quantity,
      };
    });
    const order = await createOrder(
      ctx,
      {
        items,
        key: data.key,
        customer: data.customer,
        address: data.address,
        attribution: data.attribution,
      },
      channel,
    );
    assert(
      order.currency === data.currency && order.pricing.total === data.total,
      "Price changed",
      409,
    );
    return { orderNumber: order.orderNumber };
  });
  res.json(receipt);
}
export function channelRoutes(route) {
  automationRoutes(route);
  route("get", "/channels", "channels", ({ db }) => db.list(Channel));
  route("post", "/channels", "channels", async ({ db, module, log }, body) => {
    const data = z
      .object({
        name,
        kind: z.enum(channelTypes),
        confirmation: z.boolean(),
        mappings: z
          .array(
            z
              .object({ code: name, productId: id, variant: name.optional() })
              .strict(),
          )
          .max(100)
          .default([]),
      })
      .strict()
      .parse(body);
    if (data.confirmation) module("confirmation");
    for (const map of data.mappings)
      await db.get(Product, map.productId, { active: true });
    const external = !["manual", "direct", "import"].includes(data.kind);
    assert(!external || data.mappings.length, "Map at least one product");
    assert(
      new Set(data.mappings.map((m) => m.code)).size === data.mappings.length,
      "Duplicate mapping",
    );
    const key = external ? randomBytes(32).toString("hex") : undefined;
    const doc = await db.create(Channel, {
      ...data,
      keyHash: key && hash(key),
      active: true,
    });
    await log("channel.created", doc._id);
    return { _id: doc._id, key };
  });
  route(
    "post",
    "/channels/:channel/disable",
    "channels",
    async ({ db, log }, _, params) => {
      const channel = await db.get(Channel, id.parse(params.channel));
      channel.active = false;
      await channel.save();
      await log("channel.disabled", channel._id);
      return { active: false };
    },
  );
  route(
    "put",
    "/modules",
    "settings",
    async ({ organization, db, log }, body) => {
      const requested = z.array(z.enum(modules)).parse(body);
      assert(
        requested.every((m) => organization.entitlements.includes(m)),
        "Missing entitlement",
        403,
      );
      for (const key of organization.modules.filter(
        (m) => !requested.includes(m),
      )) {
        if (key === "automations")
          assert(
            !(await db.one(Job, { status: { $nin: ["sent", "failed"] } })),
            "Resolve pending jobs",
            409,
          );
        if (key === "confirmation")
          assert(
            !(await db.one(Channel, { active: true, confirmation: true })),
            "Active channel requires confirmation",
            409,
          );
        if (key === "subscriptions")
          assert(
            !(await db.one(Order, { "items.activation": "active" })),
            "Active subscriptions remain",
            409,
          );
        if (key === "subscriptions" || key === "inventory")
          assert(
            !(await db.one(
              Product,
              key === "subscriptions"
                ? { active: true, kind: "subscription" }
                : { active: true, inventory: { $exists: true } },
            )),
            "Active product depends on module",
            409,
          );
        assert(
          !(await db.one(Order, {
            commercialStatus: { $in: ["lead", "open"] },
          })),
          "Resolve pending orders before disabling modules",
          409,
        );
      }
      organization.modules = [...new Set(requested)];
      await organization.save();
      await log("modules.changed", organization._id);
      return organization.modules;
    },
  );
}
