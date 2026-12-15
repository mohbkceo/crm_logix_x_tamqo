import mongoose from "mongoose";
import { tenantScoped } from "../../core/tenancy/plugin.js";
import { actorSchema } from "../../models/security.js";
import { CRAFT_KEYS, CUSTOMER_EXCEPTIONS, CUSTOMER_STAGES, MAX_ADS_PER_PAGE, TRACKING_LANGUAGE_KEYS } from "../../../../shared/customerTracking.js";

const { Schema } = mongoose;

// Public access to one order's tracking page. The order stays the only
// source of truth: this record holds access, never a status. It is created
// the first time an employee opens or shares the link, so orders nobody
// shares cost nothing.
//
// The token is kept readable (never selected by default) because employees
// copy the same link again later. It opens a masked, read-only view of one
// order that is already in this database, so hashing it would protect
// nothing more here.
const linkSchema = new Schema(
  {
    orderId: { type: Schema.Types.ObjectId, ref: "Order", required: true, immutable: true },
    token: { type: String, required: true, select: false },
    revokedAt: Date,
    revokedBy: actorSchema,
    regeneratedAt: Date,
    createdBy: actorSchema,
    // Order images an employee approved for the customer (none by default).
    imageIds: [Schema.Types.ObjectId],
    views: { type: Number, default: 0 },
    lastViewedAt: Date,
    // Wrong phone digits entered to unmask the delivery details.
    failedVerifications: { type: Number, default: 0 },
    lockedUntil: Date,
  },
  { timestamps: true },
);
linkSchema.plugin(tenantScoped);
linkSchema.index({ token: 1 }, { unique: true });
linkSchema.index({ orderId: 1 }, { unique: true });
export const CustomerTrackingLink = mongoose.model("CustomerTrackingLink", linkSchema);

const image = { assetId: { type: Schema.Types.ObjectId, ref: "LandingAsset" }, url: String, width: Number, height: Number };
const text = { type: String, trim: true, maxlength: 400, default: "" };

// A brand's tracking page. Every field is optional: without this record the
// page uses the brand's name and color.
const profileSchema = new Schema(
  {
    brandCode: { type: String, uppercase: true, required: true, immutable: true },
    enabled: { type: Boolean, default: true },
    displayName: { type: String, trim: true, maxlength: 120, default: "" },
    logo: { type: new Schema(image, { _id: false }), default: undefined },
    primaryColor: { type: String, match: /^#[0-9a-f]{6}$/i },
    accentColor: { type: String, match: /^#[0-9a-f]{6}$/i },
    craft: { type: String, enum: CRAFT_KEYS },
    defaultLanguage: { type: String, enum: TRACKING_LANGUAGE_KEYS, default: "ar" },
    // Replacement wording of a stage; an empty language keeps the default.
    messages: [
      new Schema(
        { stage: { type: String, enum: [...CUSTOMER_STAGES, ...CUSTOMER_EXCEPTIONS], required: true }, ar: text, fr: text, en: text },
        { _id: false },
      ),
    ],
    // Own illustrations replacing the built-in environment of a stage.
    artwork: [new Schema({ stage: { type: String, enum: CUSTOMER_STAGES, required: true }, ...image }, { _id: false })],
    support: {
      phone: { type: String, default: "" },
      whatsapp: { type: String, default: "" },
      email: { type: String, default: "" },
    },
    website: { type: String, default: "" },
    socials: {
      facebook: { type: String, default: "" },
      instagram: { type: String, default: "" },
      tiktok: { type: String, default: "" },
    },
    privacyUrl: { type: String, default: "" },
    // https origin of the brand's own domain, once it points to this server.
    publicOrigin: { type: String, default: "" },
    showProductImages: { type: Boolean, default: false },
    ads: {
      enabled: { type: Boolean, default: true },
      max: { type: Number, min: 1, max: MAX_ADS_PER_PAGE, default: 3 },
      rotate: { type: Boolean, default: true },
    },
    updatedBy: actorSchema,
  },
  { timestamps: true, optimisticConcurrency: true },
);
profileSchema.plugin(tenantScoped);
profileSchema.index({ organizationId: 1, brandCode: 1 }, { unique: true });
export const BrandTrackingProfile = mongoose.model("BrandTrackingProfile", profileSchema);
