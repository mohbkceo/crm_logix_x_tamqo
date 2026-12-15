import mongoose from "mongoose";
import { tenantScoped } from "../../core/tenancy/plugin.js";
import { actorSchema } from "../../models/security.js";
import {
  CHECKOUT_OBJECTIVES,
  DEVICE_KEYS,
  GENERATION_STATES,
  LANDING_STATUSES,
  SECTION_KEYS,
} from "../../../../shared/landingStudio.js";

const { Schema } = mongoose;
const scopedModel = (name, schema) => mongoose.model(name, schema.plugin(tenantScoped));

// One input of the Shared Inputs library (or a section-local input).
// Inherited inputs (brand resources, selected products) are copied into the
// page as references so they can be excluded per section, but they are never
// edited from the page: editing happens in the brand library or the catalog.
const inputSchema = new Schema(
  {
    kind: { type: String, enum: ["TEXT", "IMAGE"], required: true },
    category: { type: String, default: "OTHER", maxlength: 40 },
    label: { type: String, trim: true, maxlength: 120, required: true },
    text: { type: String, trim: true, maxlength: 4000, default: "" },
    assetId: { type: Schema.Types.ObjectId, ref: "LandingAsset" },
    source: { type: String, enum: ["MANUAL", "BRAND", "PRODUCT"], default: "MANUAL" },
    sourceRef: String,
  },
  { _id: true, timestamps: true },
);

const sectionSchema = new Schema(
  {
    key: { type: String, enum: SECTION_KEYS, required: true },
    enabled: { type: Boolean, default: true },
    order: { type: Number, default: 0 },
    // Shared inputs this section does not receive. Never deletes the input.
    excludedInputIds: [Schema.Types.ObjectId],
    localInputs: [inputSchema],
    instructions: { type: String, trim: true, maxlength: 2000, default: "" },
    // Use the approved Hero composition as visual style reference.
    useHeroReference: { type: Boolean, default: true },
    // Accessible text of the section image (screen readers, SEO).
    headline: { type: String, trim: true, maxlength: 200, default: "" },
    altText: { type: String, trim: true, maxlength: 300, default: "" },
    approved: {
      DESKTOP: { type: Schema.Types.ObjectId, ref: "LandingGeneration" },
      MOBILE: { type: Schema.Types.ObjectId, ref: "LandingGeneration" },
    },
  },
  { _id: false },
);

const offerSchema = new Schema(
  {
    key: { type: String, required: true, match: /^[\w:-]{1,80}$/ },
    label: { type: String, trim: true, maxlength: 120, required: true },
    description: { type: String, trim: true, maxlength: 200, default: "" },
    catalogItemId: { type: Schema.Types.ObjectId, required: true },
    // Explicit page price; empty means the ERP catalog price.
    unitPrice: { type: Number, min: 0 },
    shopifyVariantId: { type: String, default: "" },
  },
  { _id: false },
);

// A landing page owned by one brand. Its _id is shared with the page's
// integration record (MetaWorkspace.pages), so orders, Meta events, Telegram
// routing and Shopify keep the identifiers they always used.
const landingPageSchema = new Schema(
  {
    brandCode: { type: String, uppercase: true, required: true },
    name: { type: String, trim: true, maxlength: 120, required: true },
    // Public URL /lp/<slug>/ (unique across the installation).
    slug: { type: String, required: true, lowercase: true, trim: true },
    kind: { type: String, enum: ["STUDIO", "BUILTIN"], default: "STUDIO" },
    builtinKey: String,
    status: { type: String, enum: LANDING_STATUSES, default: "DRAFT" },
    language: { type: String, default: "ar-DZ" },
    seo: {
      title: { type: String, trim: true, maxlength: 120, default: "" },
      description: { type: String, trim: true, maxlength: 300, default: "" },
    },
    productIds: [Schema.Types.ObjectId],
    inputs: [inputSchema],
    sections: [sectionSchema],
    checkout: {
      objective: { type: String, enum: Object.keys(CHECKOUT_OBJECTIVES), default: "ORDER" },
      title: { type: String, trim: true, maxlength: 120, default: "" },
      subtitle: { type: String, trim: true, maxlength: 300, default: "" },
      ctaLabel: { type: String, trim: true, maxlength: 60, default: "" },
      offers: [offerSchema],
      // Order intake is opened by publishing and closed by unpublishing.
      accentColor: { type: String, match: /^#[0-9a-f]{6}$/i, default: "#293cad" },
      backgroundColor: { type: String, match: /^#[0-9a-f]{6}$/i, default: "#faf3ed" },
    },
    publishedVersionId: { type: Schema.Types.ObjectId, ref: "LandingPageVersion" },
    publishedVersionNumber: Number,
    publishedAt: Date,
    versionCount: { type: Number, default: 0 },
    archivedAt: Date,
    duplicatedFrom: Schema.Types.ObjectId,
    createdBy: actorSchema,
    updatedBy: actorSchema,
  },
  { timestamps: true, optimisticConcurrency: true },
);
landingPageSchema.index({ slug: 1 }, { unique: true });
landingPageSchema.index({ organizationId: 1, brandCode: 1, status: 1, updatedAt: -1 });
export const LandingPage = scopedModel("LandingPage", landingPageSchema);

// Immutable snapshot of what a page showed while published. The public page
// always renders its published version, never the draft.
export const LandingPageVersion = scopedModel(
  "LandingPageVersion",
  new Schema(
    {
      landingPageId: { type: Schema.Types.ObjectId, required: true },
      brandCode: String,
      number: { type: Number, required: true },
      snapshot: { type: Schema.Types.Mixed, immutable: true },
      publishedAt: { type: Date, default: Date.now },
      publishedBy: actorSchema,
      restoredFromVersionId: Schema.Types.ObjectId,
    },
    { timestamps: true },
  ).index({ landingPageId: 1, number: -1 }, { unique: true }),
);

// A stored image: an uploaded input, a generated composition or a manual
// replacement. Variants are pre-sized WebP files for responsive delivery.
export const LandingAsset = scopedModel(
  "LandingAsset",
  new Schema(
    {
      landingPageId: Schema.Types.ObjectId,
      brandCode: String,
      purpose: { type: String, enum: ["INPUT", "GENERATED", "UPLOAD", "BRAND", "ADVERTISEMENT", "TRACKING_PAGE"], required: true },
      driver: { type: String, enum: ["LOCAL", "CLOUDINARY"], required: true },
      visibility: { type: String, enum: ["PUBLIC", "PRIVATE"], default: "PRIVATE" },
      key: { type: String, required: true },
      url: { type: String, required: true },
      mime: String,
      width: Number,
      height: Number,
      bytes: Number,
      sha256: String,
      originalName: { type: String, maxlength: 200 },
      variants: [new Schema({ width: Number, height: Number, key: String, url: String }, { _id: false })],
      createdBy: actorSchema,
    },
    { timestamps: true },
  )
    .index({ landingPageId: 1, createdAt: -1 })
    .index({ key: 1 })
    .index({ "variants.key": 1 }, { sparse: true }),
);

// Brand library: resources every landing page of the brand inherits.
export const BrandResource = scopedModel(
  "BrandResource",
  new Schema(
    {
      brandCode: { type: String, uppercase: true, required: true },
      kind: { type: String, enum: ["TEXT", "IMAGE"], required: true },
      category: { type: String, default: "OTHER" },
      label: { type: String, trim: true, maxlength: 120, required: true },
      text: { type: String, trim: true, maxlength: 4000, default: "" },
      assetId: { type: Schema.Types.ObjectId, ref: "LandingAsset" },
      active: { type: Boolean, default: true },
      createdBy: actorSchema,
    },
    { timestamps: true },
  ).index({ organizationId: 1, brandCode: 1, active: 1 }),
);

// One generation request for one section and device. It is a durable job:
// the worker processes it even if the editor is closed. A request that may
// have reached OpenAI is never repeated automatically.
const generationSchema = new Schema(
  {
    landingPageId: { type: Schema.Types.ObjectId, required: true },
    brandCode: { type: String, required: true },
    sectionKey: { type: String, enum: SECTION_KEYS, required: true },
    device: { type: String, enum: DEVICE_KEYS, required: true },
    mode: { type: String, enum: ["GENERATE", "EDIT", "UPLOAD"], default: "GENERATE" },
    status: { type: String, enum: GENERATION_STATES, default: "PENDING" },
    prompt: { type: String, maxlength: 32000 },
    // Exactly what the request contains (inputs, references, prices).
    manifest: { type: Schema.Types.Mixed, default: {} },
    model: String,
    quality: String,
    size: String,
    parentGenerationId: Schema.Types.ObjectId,
    editInstructions: { type: String, maxlength: 2000 },
    requestedBy: actorSchema,
    batchId: String,
    // A section that uses the Hero as style reference waits for the Hero
    // job of the same batch and device.
    dependsOn: Schema.Types.ObjectId,
    notBefore: { type: Date, default: Date.now },
    copiedFrom: Schema.Types.ObjectId,
    lockToken: String,
    lockedUntil: Date,
    startedAt: Date,
    completedAt: Date,
    error: { message: String, code: String, ambiguous: Boolean },
    assetId: { type: Schema.Types.ObjectId, ref: "LandingAsset" },
    usage: {
      inputTokens: Number,
      outputTokens: Number,
      textTokens: Number,
      imageTokens: Number,
      totalTokens: Number,
    },
    cost: { estimatedUsd: Number, recordedUsd: Number, basis: String },
    providerRequestId: String,
  },
  { timestamps: true },
);
generationSchema.index({ landingPageId: 1, sectionKey: 1, device: 1, createdAt: -1 });
generationSchema.index({ status: 1, createdAt: 1 });
generationSchema.index({ organizationId: 1, brandCode: 1, createdAt: -1 });
export const LandingGeneration = scopedModel("LandingGeneration", generationSchema);

// Aggregated, anonymous page counters (no visitor identifiers).
export const LandingVisitDaily = scopedModel(
  "LandingVisitDaily",
  new Schema(
    {
      landingPageId: { type: Schema.Types.ObjectId, required: true },
      day: { type: String, required: true },
      visits: { type: Number, default: 0 },
      checkoutStarts: { type: Number, default: 0 },
    },
    { timestamps: true },
  ).index({ landingPageId: 1, day: 1 }, { unique: true }),
);

// ERP advertising association: which ad set a landing page is meant to serve.
// Administrative only; it never changes anything in Meta. One active
// association per page; ended associations are kept for history.
const associationSchema = new Schema(
  {
    landingPageId: { type: Schema.Types.ObjectId, required: true },
    brandCode: String,
    grantId: { type: Schema.Types.ObjectId, ref: "MetaAssetGrant" },
    adAccountId: { type: String, required: true },
    adAccountName: String,
    campaignId: { type: String, required: true },
    campaignName: String,
    adSetId: { type: String, required: true },
    adSetName: String,
    active: { type: Boolean, default: true },
    startedAt: { type: Date, default: Date.now },
    endedAt: Date,
    startedBy: actorSchema,
    endedBy: actorSchema,
    // Destination check of the ad set's ads (read-only Marketing API).
    verification: {
      state: { type: String, enum: ["UNVERIFIED", "MATCH", "PARTIAL", "MISMATCH", "ERROR"], default: "UNVERIFIED" },
      checkedAt: Date,
      error: String,
      ads: [new Schema({ adId: String, name: String, status: String, destination: String, matchesPage: Boolean }, { _id: false })],
    },
  },
  { timestamps: true },
);
associationSchema.index({ landingPageId: 1 }, { unique: true, partialFilterExpression: { active: true } });
associationSchema.index({ adSetId: 1, active: 1 });
associationSchema.index({ landingPageId: 1, startedAt: -1 });
export const LandingAdAssociation = scopedModel("LandingAdAssociation", associationSchema);

// A Meta Marketing API connection (token) of the organization. It can belong
// to the organization, a brand or an external party (agency). Brand
// ownership of assets and of landing pages are independent.
export const MetaConnection = scopedModel(
  "MetaConnection",
  new Schema(
    {
      name: { type: String, trim: true, maxlength: 100, required: true },
      ownerType: { type: String, enum: ["ORGANIZATION", "BRAND", "EXTERNAL"], default: "ORGANIZATION" },
      ownerBrandCode: String,
      ownerName: { type: String, trim: true, maxlength: 100, default: "" },
      credential: { type: String, select: false },
      hasToken: { type: Boolean, default: false },
      health: { status: { type: String, default: "UNVERIFIED" }, checkedAt: Date, error: String },
      createdBy: actorSchema,
    },
    { timestamps: true, optimisticConcurrency: true },
  ),
);

// Explicit authorization of a Meta asset for brands. AD_ACCOUNT grants come
// from a connection; DATASET grants share a tracking profile (dataset) of one
// brand's Meta workspace with other brands.
const grantSchema = new Schema(
  {
    kind: { type: String, enum: ["AD_ACCOUNT", "DATASET"], required: true },
    assetId: { type: String, required: true, match: /^\d{1,32}$/ },
    name: { type: String, trim: true, maxlength: 150, default: "" },
    connectionId: { type: Schema.Types.ObjectId, ref: "MetaConnection" },
    workspaceId: String,
    profileId: Schema.Types.ObjectId,
    ownerType: { type: String, enum: ["ORGANIZATION", "BRAND", "EXTERNAL"], default: "ORGANIZATION" },
    ownerBrandCode: String,
    ownerName: { type: String, trim: true, maxlength: 100, default: "" },
    authorizedBrandCodes: [{ type: String, uppercase: true }],
    active: { type: Boolean, default: true },
    createdBy: actorSchema,
  },
  { timestamps: true },
);
grantSchema.index({ organizationId: 1, kind: 1, assetId: 1, profileId: 1 }, { unique: true });
export const MetaAssetGrant = scopedModel("MetaAssetGrant", grantSchema);

export { CHECKOUT_OBJECTIVES };
