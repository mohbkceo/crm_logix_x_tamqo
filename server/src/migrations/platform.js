// Platform migration (expand → migrate → validate → contract) for the
// existing Logix × Tamqo database.
//
//   npm run platform:migrate                     dry run: reports, changes nothing
//   npm run platform:migrate -- --apply          backfill (idempotent, resumable)
//   npm run platform:migrate -- --validate       compare live totals with the last snapshot
//   npm run platform:migrate -- --apply --replace-indexes
//                                                 also drop superseded global unique
//                                                 indexes once validation passes
//
// The backfill writes through the MongoDB driver: no Mongoose middleware,
// timestamps, version keys, outbox entries, notifications, conversions,
// Shopify orders or courier calls are ever triggered by it.
import mongoose from "mongoose";
import { pathToFileURL } from "node:url";
import { config } from "../config.js";
import { LEGACY_ORGANIZATION_ID } from "../core/tenancy/legacy.js";
import { ensureLegacyOrganization } from "../core/tenancy/membership.js";
import { ensurePlatformDefaults } from "../platform/models.js";
import "../models/index.js";
import "../models/security.js";
import "../models/tracking.js";
import "../models/telegram.js";
import "../models/meta.js";
import "../models/delivery.js";
import "../models/deliveryWebhook.js";
import "../core/tenancy/models.js";
import "../modules/catalog/model.js";
import "../modules/workflows/model.js";
import "../modules/events/model.js";

const BATCH = 1000;
const { Schema } = mongoose;

// Run journal and snapshots (one document per run).
const PlatformMigrationRun =
  mongoose.models.PlatformMigrationRun ||
  mongoose.model(
    "PlatformMigrationRun",
    new Schema(
      {
        mode: { type: String, enum: ["DRY_RUN", "APPLY", "VALIDATE"] },
        status: { type: String, enum: ["RUNNING", "COMPLETED", "FAILED"], default: "RUNNING" },
        steps: [{ _id: false, name: String, matched: Number, modified: Number, at: Date, detail: Schema.Types.Mixed }],
        before: Schema.Types.Mixed,
        after: Schema.Types.Mixed,
        differences: [String],
        error: String,
        finishedAt: Date,
      },
      { timestamps: true },
    ),
  );

// Global unique indexes superseded by organization-scoped ones. Dropped only
// with --replace-indexes after a successful validation.
export const SUPERSEDED_INDEXES = Object.freeze([
  ["Customer", "normalizedPhone_1"],
  ["Wilaya", "agencyId_1"],
  ["OrderSource", "isDefault_1"],
  ["ExpenseCategory", "business_1_name_1"],
  ["ImportMapping", "normalizedValue_1"],
  ["Order", "importFingerprint_1"],
  ["Expense", "sourceKey_1"],
  ["TrackingIssueType", "code_1"],
  ["DeliveryAgency", "code_1"],
  ["TelegramUpdate", "updateId_1"],
]);

// Organization-owned collections: every model with the tenant plugin.
export const tenantModels = () =>
  mongoose
    .modelNames()
    .map((name) => mongoose.model(name))
    // Only collections with the tenant plugin (immutable organizationId).
    // Sessions, memberships, support grants and the platform audit log merely
    // reference an organization and are never stamped.
    .filter((m) => m.schema.path("organizationId")?.options?.immutable === true);

// Collections introduced by the platform (created, not migrated).
const PLATFORM_MODELS = new Set(["Brand", "Location", "Role", "Team", "Invitation", "Workflow", "CatalogItem", "DomainEvent", "Automation", "AutomationRun"]);
const unowned = { $or: [{ organizationId: { $exists: false } }, { organizationId: null }] };
const sum = (field) => ({ $sum: { $ifNull: [field, 0] } });
const cents = (n) => Math.round((Number(n) || 0) * 100);

// Read-only financial and operational fingerprint of the database. Taken
// before and after the backfill; the two must be identical.
export async function snapshot() {
  const db = (name) => mongoose.model(name).collection;
  const counts = {};
  for (const model of tenantModels())
    if (!PLATFORM_MODELS.has(model.modelName)) counts[model.modelName] = await model.collection.countDocuments({});
  const [orders] = await db("Order")
    .aggregate([
      {
        $group: {
          _id: null,
          count: { $sum: 1 },
          deleted: { $sum: { $cond: [{ $ifNull: ["$deletedAt", false] }, 1, 0] } },
          totalOrderValue: sum("$totalOrderValue"),
          productRevenue: sum("$productRevenue"),
          logixRevenue: sum("$logixRevenue"),
          tamqoRevenue: sum("$tamqoRevenue"),
          deliveryCharged: sum("$deliveryCharged"),
          amountPaidOnline: sum("$payment.amountPaidOnline"),
          amountCollected: sum("$payment.amountCollected"),
          refundedAmount: sum("$refundedAmount"),
        },
      },
    ])
    .toArray();
  const byBusinessType = await db("Order").aggregate([{ $group: { _id: "$businessType", count: { $sum: 1 }, total: sum("$totalOrderValue") } }, { $sort: { _id: 1 } }]).toArray();
  const byStatus = await db("Order").aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }, { $sort: { _id: 1 } }]).toArray();
  const expenses = await db("Expense").aggregate([{ $group: { _id: "$business", count: { $sum: 1 }, amount: sum("$amount") } }, { $sort: { _id: 1 } }]).toArray();
  const sales = await db("Sale").aggregate([{ $group: { _id: "$business", count: { $sum: 1 }, amount: sum("$amount") } }, { $sort: { _id: 1 } }]).toArray();
  const externalIds = {
    shipmentTracking: await db("Shipment").countDocuments({ tracking: { $type: "string" } }),
    shipmentParcels: await db("Shipment").countDocuments({ providerParcelId: { $type: "string" } }),
    shopifyOrders: await db("Order").countDocuments({ "shopify.orderId": { $type: "string" } }),
    intakeKeys: await db("Order").countDocuments({ "acquisition.intakeKey": { $type: "string" } }),
    metaEvents: await db("MetaEvent").countDocuments({}),
    acceptedMetaEvents: await db("MetaEvent").countDocuments({ state: "ACCEPTED" }),
  };
  const round2 = (v) => (typeof v === "number" ? Math.round(v * 100) / 100 : v);
  return {
    counts,
    orders: orders ? Object.fromEntries(Object.entries(orders).filter(([k]) => k !== "_id").map(([k, v]) => [k, round2(v)])) : {},
    byBusinessType: byBusinessType.map((r) => ({ ...r, total: round2(r.total) })),
    byStatus,
    expenses: expenses.map((r) => ({ ...r, amount: round2(r.amount) })),
    sales: sales.map((r) => ({ ...r, amount: round2(r.amount) })),
    externalIds,
    users: await mongoose.model("User").collection.countDocuments({}),
  };
}

export function compareSnapshots(before, after) {
  const differences = [];
  const walk = (a, b, path) => {
    if (a && typeof a === "object" && b && typeof b === "object") {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) walk(a[key], b[key], path ? `${path}.${key}` : key);
    } else if (JSON.stringify(a) !== JSON.stringify(b)) differences.push(`${path}: ${JSON.stringify(a)} → ${JSON.stringify(b)}`);
  };
  walk(before, after, "");
  return differences;
}

// Backfill-specific checks (after apply): every record is owned, every
// legacy order's brand allocations reproduce its stored revenue.
export async function integrityReport() {
  const unownedRecords = {};
  for (const model of tenantModels()) {
    const n = await model.collection.countDocuments(unowned);
    if (n) unownedRecords[model.modelName] = n;
  }
  const orders = mongoose.model("Order").collection;
  const missingAllocations = await orders.countDocuments({ revenueAllocations: { $exists: false } });
  const mismatched = [];
  const cursor = orders.find({ revenueAllocations: { $exists: true } }, { projection: { orderNumber: 1, productRevenue: 1, revenueAllocations: 1, logixRevenue: 1, tamqoRevenue: 1, businessType: 1 } });
  for await (const o of cursor) {
    const total = (o.revenueAllocations || []).reduce((s, a) => s + cents(a.amount), 0);
    if (total !== cents(o.productRevenue)) mismatched.push(o.orderNumber);
    if (["LOGIX_ONLY", "TAMQO_ONLY", "PARTNERSHIP"].includes(o.businessType)) {
      const by = Object.fromEntries((o.revenueAllocations || []).map((a) => [a.brandCode, cents(a.amount)]));
      if ((by.LOGIX || 0) !== cents(o.logixRevenue) || (by.TAMQO || 0) !== cents(o.tamqoRevenue)) mismatched.push(o.orderNumber);
    }
  }
  return { unownedRecords, missingAllocations, allocationMismatches: [...new Set(mismatched)].slice(0, 100), allocationMismatchCount: new Set(mismatched).size };
}

async function step(run, name, fn, apply) {
  const result = await fn(apply);
  run.steps.push({ name, at: new Date(), ...result });
  await run.save();
  console.log(`  ${apply ? "✓" : "·"} ${name}: ${result.matched ?? 0} matched, ${result.modified ?? 0} ${apply ? "modified" : "would change"}`);
  return result;
}

// Stamps every unowned record of a collection with the legacy organization,
// in batches; interrupted runs resume where they stopped.
async function stampCollection(model, apply) {
  const matched = await model.collection.countDocuments(unowned);
  if (!apply || !matched) return { matched, modified: 0 };
  let modified = 0;
  for (;;) {
    const ids = (await model.collection.find(unowned, { projection: { _id: 1 } }).limit(BATCH).toArray()).map((d) => d._id);
    if (!ids.length) break;
    const result = await model.collection.updateMany({ _id: { $in: ids }, ...unowned }, { $set: { organizationId: LEGACY_ORGANIZATION_ID } });
    modified += result.modifiedCount;
  }
  return { matched, modified };
}

// Generalized revenue allocations of historical orders, derived from their
// stored revenue fields (never recomputed from current catalog prices).
async function backfillOrderAllocations(apply) {
  const orders = mongoose.model("Order").collection;
  const filter = { revenueAllocations: { $exists: false } };
  const matched = await orders.countDocuments(filter);
  if (!apply || !matched) return { matched, modified: 0 };
  const result = await orders.updateMany(filter, [
    {
      $set: {
        brandCodes: {
          $reduce: {
            input: "$items.business",
            initialValue: [],
            in: { $cond: [{ $in: ["$$this", "$$value"] }, "$$value", { $concatArrays: ["$$value", ["$$this"]] }] },
          },
        },
      },
    },
    {
      $set: {
        revenueAllocations: {
          $map: {
            input: "$brandCodes",
            as: "code",
            in: {
              brandCode: "$$code",
              amount: {
                $switch: {
                  branches: [
                    { case: { $eq: ["$$code", "LOGIX"] }, then: { $ifNull: ["$logixRevenue", 0] } },
                    { case: { $eq: ["$$code", "TAMQO"] }, then: { $ifNull: ["$tamqoRevenue", 0] } },
                  ],
                  default: {
                    $sum: {
                      $map: {
                        input: { $filter: { input: "$items", as: "i", cond: { $eq: ["$$i.business", "$$code"] } } },
                        as: "i",
                        in: "$$i.subtotal",
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  ]);
  return { matched, modified: result.modifiedCount };
}

async function backfillRefundAllocations(apply) {
  const orders = mongoose.model("Order").collection;
  const filter = { refunds: { $elemMatch: { brandAllocations: { $exists: false } } } };
  const matched = await orders.countDocuments(filter);
  if (!apply || !matched) return { matched, modified: 0 };
  const result = await orders.updateMany(filter, [
    {
      $set: {
        refunds: {
          $map: {
            input: "$refunds",
            as: "r",
            in: {
              $cond: [
                { $ifNull: ["$$r.brandAllocations", false] },
                "$$r",
                {
                  $mergeObjects: [
                    "$$r",
                    {
                      brandAllocations: {
                        $filter: {
                          input: [
                            { brandCode: "LOGIX", amount: { $ifNull: ["$$r.allocations.LOGIX", 0] } },
                            { brandCode: "TAMQO", amount: { $ifNull: ["$$r.allocations.TAMQO", 0] } },
                          ],
                          as: "a",
                          cond: { $gt: ["$$a.amount", 0] },
                        },
                      },
                    },
                  ],
                },
              ],
            },
          },
        },
      },
    },
  ]);
  return { matched, modified: result.modifiedCount };
}

export async function replaceIndexes(apply) {
  const detail = [];
  for (const [name, index] of SUPERSEDED_INDEXES) {
    const model = mongoose.model(name);
    const existing = await model.collection.indexes().catch(() => []);
    if (!existing.some((i) => i.name === index)) continue;
    // The organization-scoped replacement is built first; a unique build that
    // fails means the data does not satisfy it and nothing is dropped.
    if (apply) {
      await model.createIndexes();
      await model.collection.dropIndex(index);
    }
    detail.push(`${model.collection.collectionName}.${index}`);
  }
  return { matched: detail.length, modified: apply ? detail.length : 0, detail };
}

export async function runPlatformMigration({ apply = false, validate = false, replaceIndexesToo = false } = {}) {
  const mode = validate ? "VALIDATE" : apply ? "APPLY" : "DRY_RUN";
  const run = await PlatformMigrationRun.create({ mode, steps: [] });
  console.log(`Platform migration — ${mode}`);
  try {
    if (validate) {
      const last = await PlatformMigrationRun.findOne({ mode: "APPLY", status: "COMPLETED" }).sort({ createdAt: -1 }).lean();
      const now = await snapshot();
      run.after = now;
      run.differences = last ? compareSnapshots(last.after, now) : ["No completed APPLY run to compare with."];
      const integrity = await integrityReport();
      run.steps.push({ name: "integrity", at: new Date(), detail: integrity });
      run.status = "COMPLETED";
      run.finishedAt = new Date();
      await run.save();
      return { mode, differences: run.differences, integrity };
    }
    run.before = await snapshot();
    await run.save();
    if (apply) {
      await ensurePlatformDefaults();
      await ensureLegacyOrganization();
    }
    for (const model of tenantModels()) await step(run, `stamp ${model.modelName}`, (a) => stampCollection(model, a), apply);
    await step(run, "order revenue allocations", backfillOrderAllocations, apply);
    await step(run, "refund brand allocations", backfillRefundAllocations, apply);
    run.after = await snapshot();
    // Ownership and allocations are new fields: every count, total and
    // external identifier must be unchanged.
    run.differences = compareSnapshots(run.before, run.after);
    const integrity = apply ? await integrityReport() : null;
    if (integrity) run.steps.push({ name: "integrity", at: new Date(), detail: integrity });
    const valid = !run.differences.length && (!integrity || (!Object.keys(integrity.unownedRecords).length && !integrity.allocationMismatchCount));
    if (replaceIndexesToo) {
      if (!apply || !valid) throw new Error("Indexes are replaced only by a successful --apply run with no validation differences.");
      await step(run, "replace superseded global unique indexes", replaceIndexes, true);
    } else if (!apply) {
      const pending = await replaceIndexes(false);
      if (pending.detail.length) console.log(`  · superseded indexes still present: ${pending.detail.join(", ")}`);
    }
    run.status = "COMPLETED";
    run.finishedAt = new Date();
    await run.save();
    return { mode, steps: run.steps, differences: run.differences, integrity, valid };
  } catch (error) {
    run.status = "FAILED";
    run.error = String(error.message).slice(0, 1000);
    run.finishedAt = new Date();
    await run.save();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = new Set(process.argv.slice(2));
  if (!config.mongoUri) throw new Error("Set MONGODB_URI to the database to migrate (use a rehearsal copy first).");
  await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 10000 });
  try {
    const result = await runPlatformMigration({
      apply: args.has("--apply"),
      validate: args.has("--validate"),
      replaceIndexesToo: args.has("--replace-indexes"),
    });
    if (result.differences?.length) {
      console.log("Differences:");
      for (const d of result.differences) console.log(`  ✗ ${d}`);
    } else console.log("Validation: no differences in counts, financial totals or external identifiers.");
    if (result.integrity) console.log("Integrity:", JSON.stringify(result.integrity));
    if (result.differences?.length || result.valid === false) process.exitCode = 2;
  } finally {
    await mongoose.disconnect();
  }
}
