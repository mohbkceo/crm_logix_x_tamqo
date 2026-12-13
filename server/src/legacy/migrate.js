import mongoose from "mongoose";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { legacyId, legacyModels } from "./partition.js";
import "../models/abexApiTraffic.js";
import "../models/delivery.js";
import "../models/deliveryWebhook.js";
import "../models/media.js";
import "../models/meta.js";
import "../models/telegram.js";
import { User } from "../models/security.js";
import { LogixProduct, TamqoPlan, Order } from "../models/index.js";
import { Brand, Member, Organization, owned } from "../platform/store.js";
import { Product, Workflow } from "../platform/catalog.js";
import {
  scopedRevenue,
  scopedRefund,
  isRealized,
} from "../services/analyticsService.js";
import { isDeepStrictEqual } from "node:util";
import { modules } from "../../../shared/platform.js";

export const LegacyLink = owned(
  "LegacyLink",
  {
    source: String,
    sourceId: mongoose.Schema.Types.ObjectId,
    snapshot: Object,
  },
  [{ source: 1, sourceId: 1 }],
);
const missing = { organizationId: { $exists: false } };
const partition = { organizationId: legacyId };
async function fingerprint(collection) {
  const hash = createHash("sha256");
  let count = 0;
  for await (const row of collection
    .find({}, { projection: { organizationId: 0 } })
    .sort({ _id: 1 })) {
    hash.update(mongoose.mongo.BSON.serialize(row));
    count++;
  }
  return { count, digest: hash.digest("hex") };
}
async function insertOnce(Model, key, data) {
  await Model.collection.updateOne(
    key,
    {
      $setOnInsert: {
        ...data,
        createdAt: new Date(),
        updatedAt: new Date(),
        __v: 0,
      },
    },
    { upsert: true },
  );
  await checkProjection(Model, key, data);
}
// Compare each immutable projection on resume. Never overwrite a divergent copy.
async function checkProjection(Model, key, data) {
  const actual = await Model.collection.findOne(key);
  const normalize = (value) =>
    mongoose.mongo.BSON.serialize({ value }, { ignoreUndefined: false });
  for (const field of Object.keys(data)) {
    if (
      !isDeepStrictEqual(
        normalize(actual[field] ?? null),
        normalize(data[field] ?? null),
      )
    )
      throw Error("Projection mismatch: " + Model.modelName + "." + field);
  }
}
function minor(value) {
  const result = Math.round(value * 100);
  if (!Number.isSafeInteger(result) || result / 100 !== value)
    throw Error("Unsupported historical price precision");
  return result;
}
async function project() {
  await insertOnce(
    Organization,
    { _id: legacyId },
    {
      name: "Logix × Tamqo",
      legacy: true,
      status: "active",
      currency: "DZD",
      template: "Mixed",
      modules,
      entitlements: modules,
    },
  );
  const brands = {};
  for (const name of ["LOGIX", "TAMQO"]) {
    const key = { ...partition, name };
    await insertOnce(Brand, key, {});
    brands[name] = (await Brand.collection.findOne(key))._id;
  }
  const workflowKey = { ...partition, name: "Legacy production", version: 1 };
  await insertOnce(Workflow, workflowKey, {
    types: ["customized"],
    brandIds: [brands.LOGIX],
    stages: [
      { name: "New", milestone: "new", next: ["PREPARING"] },
      { name: "PREPARING", milestone: "design", next: ["AT_PRODUCTION"] },
      {
        name: "AT_PRODUCTION",
        milestone: "production",
        next: ["PREPARING", "READY_TO_SHIP"],
      },
      {
        name: "READY_TO_SHIP",
        milestone: "ready",
        next: ["AT_PRODUCTION", "Delivered"],
      },
      { name: "Delivered", milestone: "delivered", next: [] },
    ].map((stage) => ({ ...stage, roles: [], required: [] })),
  });
  const workflowId = (await Workflow.collection.findOne(workflowKey))._id;
  for await (const user of User.find().lean().cursor()) {
    const { role, businessAccess, permissions, operationalRoles } = user;
    await insertOnce(
      Member,
      { ...partition, userId: user._id },
      {
        name: user.name,
        role,
        disabled: user.status !== "ACTIVE",
        legacyAccess: { businessAccess, permissions, operationalRoles },
      },
    );
  }
  for (const [model, business, type] of [
    [LogixProduct, "LOGIX", "customized"],
    [TamqoPlan, "TAMQO", "subscription"],
  ]) {
    for await (const row of model.find().lean().cursor()) {
      await insertOnce(
        Product,
        { ...partition, _id: row._id },
        {
          brandId: brands[business],
          name: row.name,
          kind: type,
          sku: model.modelName + "-" + row._id,
          price: minor(row.price),
          currency: "DZD",
          active: row.active !== false,
          shipping: type === "customized",
          ...(type === "subscription"
            ? { subscription: { durationDays: row.durationDays } }
            : { workflowId }),
        },
      );
      await insertOnce(
        LegacyLink,
        { ...partition, source: model.modelName, sourceId: row._id },
        {
          snapshot: {
            brandId: brands[business],
            type,
            name: row.name,
            price: row.price,
            active: row.active,
            ...(row.durationDays ? { durationDays: row.durationDays } : {}),
          },
        },
      );
    }
  }
  const totals = {
    orders: 0,
    logix: 0,
    tamqo: 0,
    refunds: 0,
    online: 0,
    collected: 0,
    shipping: 0,
    realized: 0,
  };
  for await (const order of Order.find().lean().cursor()) {
    const allocations = Object.entries(brands)
      .filter(([key]) => order.items.some((i) => i.business === key))
      .map(([key, brandId]) => ({
        brandId,
        revenue: order[key.toLowerCase() + "Revenue"],
        refunds: (order.refunds || []).map((r) => r.allocations?.[key] ?? 0),
      }));
    for (const allocation of allocations) {
      const business = Object.keys(brands).find((k) =>
        brands[k].equals(allocation.brandId),
      );
      const allocated = allocation.refunds.reduce(
        (sum, v) => sum + minor(v),
        0,
      );
      if (
        minor(allocation.revenue) !== minor(scopedRevenue(order, business)) ||
        allocated !== minor(scopedRefund(order, business))
      )
        throw Error("Historical brand allocation mismatch: " + order._id);
    }
    const subtotal = allocations.reduce((sum, a) => sum + minor(a.revenue), 0);
    const refunds = minor(scopedRefund(order, "ALL"));
    if (
      subtotal + minor(order.deliveryCharged) !==
        minor(order.totalOrderValue) ||
      subtotal !== minor(order.productRevenue)
    )
      throw Error("Historical order mismatch: " + order._id);
    if (!order.deletedAt && !order.confirmationHold) {
      totals.orders++;
      totals.logix += minor(order.logixRevenue);
      totals.tamqo += minor(order.tamqoRevenue);
      totals.refunds += refunds;
      totals.online += minor(order.payment.amountPaidOnline);
      totals.collected += minor(order.payment.amountCollected ?? 0);
      totals.shipping += minor(order.deliveryCharged);
      if (isRealized(order)) totals.realized += subtotal - refunds;
    }
    await insertOnce(
      LegacyLink,
      { ...partition, source: "Order", sourceId: order._id },
      {
        snapshot: {
          allocations,
          deliveryCharged: order.deliveryCharged,
          payment: order.payment,
        },
      },
    );
  }
  if (!Object.values(totals).every(Number.isSafeInteger))
    throw Error("Historical totals exceed supported range");
  return totals;
}
export async function migrateLegacy({
  apply = false,
  report = console.log,
} = {}) {
  const org = await Organization.findById(legacyId);
  if (org && !org.legacy) throw Error("Legacy identifier occupied");
  const baseline = new Map();
  for (const model of [...legacyModels, User]) {
    const c = model.collection;
    if (
      model !== User &&
      (await c.findOne(
        { organizationId: { $exists: true, $ne: legacyId } },
        { projection: { _id: 1 } },
      ))
    )
      throw Error("Unexpected ownership in " + c.name);
    const before = await fingerprint(c);
    baseline.set(model, before);
    report({
      collection: c.name,
      count: before.count,
      missing: model === User ? 0 : await c.countDocuments(missing),
    });
  }
  if (!apply) return;
  for (const model of [
    Organization,
    Brand,
    Member,
    LegacyLink,
    Product,
    Workflow,
  ])
    await model.createIndexes();
  for (const model of legacyModels) {
    const c = model.collection;
    let batch;
    do {
      batch = await c
        .find(missing, { projection: { _id: 1 } })
        .limit(500)
        .toArray();
      if (batch.length) {
        const result = await c.updateMany(
          { ...missing, _id: { $in: batch.map((r) => r._id) } },
          { $set: partition },
        );
        report({ collection: c.name, tagged: result.modifiedCount });
      }
    } while (batch.length === 500);
  }
  const totals = await project();
  for (const [model, before] of baseline) {
    const c = model.collection;
    const after = await fingerprint(c);
    if (
      before.count !== after.count ||
      before.digest !== after.digest ||
      (model !== User && (await c.countDocuments(partition)) !== before.count)
    )
      throw Error("Source changed during rehearsal: " + c.name);
  }
  report({ verified: baseline.size, totals });
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const uri = process.env.REHEARSAL_URI;
  if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/rehearsal_[a-zA-Z0-9_]+$/.test(uri))
    throw Error("Use a local rehearsal database");
  await mongoose.connect(uri, {
    autoCreate: false,
    autoIndex: false,
    directConnection: true,
  });
  try {
    await migrateLegacy({ apply: process.argv.includes("--apply") });
  } finally {
    await mongoose.disconnect();
  }
}
