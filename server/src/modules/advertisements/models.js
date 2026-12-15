import mongoose from "mongoose";
import { tenantScoped } from "../../core/tenancy/plugin.js";
import { actorSchema } from "../../models/security.js";
import { AD_ADVERTISERS, AD_EVENTS, AD_STATUSES, CUSTOMER_STAGES } from "../../../../shared/customerTracking.js";
import { PRODUCT_TYPES } from "../../../../shared/workflows.js";

const { Schema } = mongoose;

// An advertisement is one uploaded image plus its own contact details. The
// contacts belong to the advertisement only: they are never read from the
// employees who handle the customer's order.
const advertisementSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    status: { type: String, enum: AD_STATUSES, default: "DRAFT" },
    advertiser: {
      type: { type: String, enum: AD_ADVERTISERS.map((a) => a.key), default: "BRAND" },
      brandCode: { type: String, uppercase: true },
      name: { type: String, trim: true, maxlength: 120, default: "" },
    },
    image: {
      type: new Schema(
        {
          assetId: { type: Schema.Types.ObjectId, ref: "LandingAsset" },
          url: String,
          width: Number,
          height: Number,
          variants: [new Schema({ width: Number, height: Number, url: String }, { _id: false })],
        },
        { _id: false },
      ),
      default: undefined,
    },
    // Read aloud by screen readers; never printed beside the image.
    altText: { type: String, trim: true, maxlength: 300, default: "" },
    contact: {
      // Responsible employee or external representative (internal).
      name: { type: String, trim: true, maxlength: 120, default: "" },
      userId: { type: Schema.Types.ObjectId, ref: "User" },
      phones: [{ type: String, maxlength: 30 }],
      whatsapp: { type: String, default: "" },
      website: { type: String, default: "" },
      // Someone confirmed that these numbers may be shown to the public.
      publicApproval: { type: new Schema({ by: actorSchema, at: Date }, { _id: false }), default: undefined },
    },
    allBrands: { type: Boolean, default: false },
    brandCodes: [{ type: String, uppercase: true }],
    // Empty lists mean no restriction.
    productTypes: [{ type: String, enum: PRODUCT_TYPES }],
    stages: [{ type: String, enum: CUSTOMER_STAGES }],
    priority: { type: Number, min: 1, max: 3, default: 2 },
    sortOrder: { type: Number, default: 0, min: 0, max: 10000 },
    startsAt: Date,
    endsAt: Date,
    publishedAt: Date,
    createdBy: actorSchema,
    updatedBy: actorSchema,
  },
  { timestamps: true, optimisticConcurrency: true },
);
advertisementSchema.plugin(tenantScoped);
advertisementSchema.index({ organizationId: 1, status: 1, priority: -1, sortOrder: 1 });
export const Advertisement = mongoose.model("Advertisement", advertisementSchema);

// Anonymous daily totals per advertisement and displaying brand. No
// customer, order, token or address is stored.
const dailySchema = new Schema(
  {
    advertisementId: { type: Schema.Types.ObjectId, ref: "Advertisement", required: true },
    brandCode: { type: String, uppercase: true, required: true },
    day: { type: String, required: true },
    ...Object.fromEntries(Object.values(AD_EVENTS).map((field) => [field, { type: Number, default: 0 }])),
  },
  { timestamps: false, versionKey: false },
);
dailySchema.plugin(tenantScoped);
dailySchema.index({ advertisementId: 1, day: 1, brandCode: 1 }, { unique: true });
export const AdvertisementDaily = mongoose.model("AdvertisementDaily", dailySchema);
