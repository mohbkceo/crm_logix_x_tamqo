import { Router } from "express";
import { z } from "zod";
import { assert } from "../../errors.js";
import { P, can, requirePermission, requireBusinesses } from "../../authorization.js";
import { audit } from "../../models/security.js";
import { objectId } from "../../services/filters.js";
import { CatalogItem } from "./model.js";
import { Brand } from "../../core/tenancy/models.js";
import { listCatalog } from "../../services/catalogService.js";
import { PRODUCT_TYPES } from "../../../../shared/workflows.js";

export const catalogRoutes = Router();
const r = catalogRoutes;
const manage = requirePermission(P.catalog.manage);
const money = z.number().finite().min(0).max(1e9).refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 0.0001, "Use at most two decimal places");

const input = z
  .object({
    brandCode: z.string().trim().toUpperCase(),
    name: z.string().trim().min(1).max(150),
    description: z.string().trim().max(2000).optional(),
    productType: z.enum(PRODUCT_TYPES),
    sku: z.string().trim().min(1).max(80).optional(),
    price: money,
    costPrice: money.optional(),
    currency: z.string().trim().length(3).toUpperCase().optional(),
    variants: z.array(z.object({ name: z.string().trim().min(1).max(100), sku: z.string().trim().max(80).optional(), price: money.optional(), costPrice: money.optional(), active: z.boolean().optional() }).strict()).max(100).optional(),
    customFields: z
      .array(z.object({ key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/), label: z.string().trim().min(1).max(80), type: z.enum(["TEXT", "NUMBER", "SELECT", "BOOLEAN"]).optional(), required: z.boolean().optional(), options: z.array(z.string().max(80)).max(50).optional() }).strict())
      .max(20)
      .optional(),
    fulfillment: z.object({ requiresShipping: z.boolean().optional(), requiresProduction: z.boolean().optional() }).strict().optional(),
    workflowKey: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/).optional(),
    subscription: z.object({ durationDays: z.number().int().min(1).max(3650), renewable: z.boolean().optional() }).strict().optional(),
    inventory: z.object({ tracked: z.boolean(), quantity: z.number().int().optional(), lowStockThreshold: z.number().int().min(0).optional() }).strict().optional(),
    bundle: z.array(z.object({ catalogItemId: z.string().regex(/^[a-f\d]{24}$/i), quantity: z.number().int().min(1).max(1000) }).strict()).max(50).optional(),
    active: z.boolean().optional(),
    sortOrder: z.number().int().optional(),
  })
  .strict();

const canRead = (user) =>
  [P.catalog.view, P.catalog.manage, P.orders.create, P.orders.updateOwn, P.orders.updateAll, P.sales.create, P.logixProducts.view, P.tamqoPlans.view].some((p) => can(user, p));

async function assertBrand(user, code) {
  assert(await Brand.exists({ code, active: true }), "Select an active brand.");
  requireBusinesses(user, [code]);
}

r.get("/", async (req, res) => {
  assert(canRead(req.user), "Catalog permission denied", 403);
  const items = await listCatalog({ includeInactive: req.query.includeInactive === "true" && can(req.user, P.catalog.manage) });
  const brands = new Set(req.user.businessAccess || []);
  res.json(req.user.role === "SUPER_ADMIN" ? items : items.filter((i) => brands.has(i.brandCode)));
});
r.get("/:id", async (req, res) => {
  assert(canRead(req.user), "Catalog permission denied", 403);
  const item = await CatalogItem.findById(objectId(req.params.id)).lean();
  assert(item, "Catalog item not found", 404);
  requireBusinesses(req.user, [item.brandCode]);
  res.json(item);
});
r.post("/", manage, async (req, res) => {
  const data = input.parse(req.body);
  await assertBrand(req.user, data.brandCode);
  if (data.bundle?.length)
    assert((await CatalogItem.countDocuments({ _id: { $in: data.bundle.map((b) => b.catalogItemId) }, productType: { $ne: "BUNDLE" } })) === new Set(data.bundle.map((b) => b.catalogItemId)).size, "Bundles can only contain existing, non-bundle items.");
  const item = await CatalogItem.create({ ...data, createdBy: req.actor, updatedBy: req.actor });
  await audit(req.actor, "CATALOG_ITEM_CREATED", "CatalogItem", item._id, item.brandCode, { productType: item.productType, price: item.price });
  res.status(201).json(item);
});
r.patch("/:id", manage, async (req, res) => {
  const item = await CatalogItem.findById(objectId(req.params.id));
  assert(item, "Catalog item not found. Legacy Logix products and Tamqo plans are managed in their own catalog pages.", 404);
  requireBusinesses(req.user, [item.brandCode]);
  const data = input.partial().parse(req.body);
  // Brand and product type define how historical orders were fulfilled.
  assert(!data.brandCode || data.brandCode === item.brandCode, "The brand of a catalog item cannot change.");
  assert(!data.productType || data.productType === item.productType, "The product type of a catalog item cannot change.");
  // A partial fulfillment edit must preserve the other fulfillment flag.
  if (data.fulfillment) data.fulfillment = { ...item.toObject().fulfillment, ...data.fulfillment };
  Object.assign(item, data, { updatedBy: req.actor });
  await item.save();
  // Orders keep their own snapshot: catalog changes never alter history.
  await audit(req.actor, "CATALOG_ITEM_UPDATED", "CatalogItem", item._id, item.brandCode, { fields: Object.keys(data) });
  res.json(item);
});
