import mongoose from "mongoose";
import { tenantScoped } from "../../core/tenancy/plugin.js";
import { actorSchema } from "../../models/security.js";
import { PRODUCT_TYPES } from "../../../../shared/workflows.js";

const { Schema } = mongoose;
const amount = { type: Number, min: 0 };

// Universal catalog item: physical, customized, digital, service,
// subscription or bundle. Conditional fields depend on the product type and
// are validated on save. The legacy workspace's Logix products and Tamqo
// plans stay in their historical collections and are presented through the
// catalog adapter (see catalogService) with their original identifiers.
const catalogItemSchema = new Schema(
  {
    brandCode: { type: String, uppercase: true, required: true },
    name: { type: String, required: true, trim: true, maxlength: 150 },
    description: { type: String, trim: true, maxlength: 2000, default: "" },
    productType: { type: String, enum: PRODUCT_TYPES, required: true },
    sku: { type: String, trim: true, maxlength: 80 },
    price: { ...amount, required: true },
    costPrice: amount,
    currency: { type: String, uppercase: true, default: "DZD" },
    variants: [
      new Schema(
        {
          name: { type: String, required: true, trim: true, maxlength: 100 },
          sku: { type: String, trim: true, maxlength: 80 },
          price: amount,
          costPrice: amount,
          active: { type: Boolean, default: true },
        },
        { _id: true },
      ),
    ],
    images: [new Schema({ url: String, public_id: String }, { _id: false })],
    customFields: [
      new Schema(
        {
          key: { type: String, required: true, match: /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/ },
          label: { type: String, required: true, maxlength: 80 },
          type: { type: String, enum: ["TEXT", "NUMBER", "SELECT", "BOOLEAN"], default: "TEXT" },
          required: { type: Boolean, default: false },
          options: [String],
        },
        { _id: false },
      ),
    ],
    fulfillment: {
      requiresShipping: Boolean,
      requiresProduction: Boolean,
    },
    workflowKey: String,
    subscription: {
      durationDays: { type: Number, min: 1 },
      renewable: { type: Boolean, default: true },
    },
    inventory: {
      tracked: { type: Boolean, default: false },
      quantity: { type: Number, default: 0 },
      lowStockThreshold: { type: Number, min: 0 },
    },
    bundle: [
      new Schema(
        { catalogItemId: { type: Schema.Types.ObjectId, ref: "CatalogItem", required: true }, quantity: { type: Number, min: 1, default: 1 } },
        { _id: false },
      ),
    ],
    active: { type: Boolean, default: true },
    sortOrder: { type: Number, default: 0 },
    createdBy: actorSchema,
    updatedBy: actorSchema,
  },
  { timestamps: true, optimisticConcurrency: true },
);
catalogItemSchema.plugin(tenantScoped);
catalogItemSchema.index({ organizationId: 1, brandCode: 1, active: 1, sortOrder: 1 });
catalogItemSchema.index({ organizationId: 1, sku: 1 }, { unique: true, partialFilterExpression: { sku: { $type: "string" } } });

const SHIPPED = ["PHYSICAL", "CUSTOMIZED"];
catalogItemSchema.pre("validate", function applyTypeRules() {
  const type = this.productType;
  const shipped = SHIPPED.includes(type)
    || (type === "BUNDLE" && this.fulfillment?.requiresShipping !== false)
    || (type === "SUBSCRIPTION" && this.fulfillment?.requiresShipping === true);
  this.fulfillment = {
    requiresShipping: shipped,
    requiresProduction: type === "CUSTOMIZED" ? this.fulfillment?.requiresProduction !== false : Boolean(this.fulfillment?.requiresProduction && shipped),
  };
  if (type === "SUBSCRIPTION" && !this.subscription?.durationDays)
    this.invalidate("subscription.durationDays", "A subscription needs a duration.");
  if (type !== "SUBSCRIPTION") this.subscription = undefined;
  if (["SERVICE", "DIGITAL", "SUBSCRIPTION"].includes(type) && this.inventory?.tracked)
    this.invalidate("inventory.tracked", "Inventory applies to physical products only.");
  if (type === "BUNDLE" && !this.bundle?.length) this.invalidate("bundle", "A bundle needs at least one item.");
  if (type !== "BUNDLE") this.bundle = [];
});
export const CatalogItem = mongoose.model("CatalogItem", catalogItemSchema);
