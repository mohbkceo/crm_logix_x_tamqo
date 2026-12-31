import mongoose from "mongoose";
import { tenantScoped } from "../../core/tenancy/plugin.js";
import { actorSchema } from "../../models/security.js";
import {
  CHECKOUT_OWNERS,
  CUSTOM_FIELD_TYPES,
  EXTERNAL_OBJECTIVES,
  FIELD_MODES,
  FREE_SHIPPING_MODES,
  PRICING_OWNERS,
  TARGET_TECHNOLOGIES,
  TRACKING_EVENT_NAMES,
  TRACKING_OWNERS,
  UNKNOWN_FEE_MODES,
} from "../../../../shared/externalLanding.js";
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

// Configuration of a page hosted outside the ERP. The product mapping, order
// intake switch, tracking profile, routing, secret flag and health stay in
// the page's integration record (MetaWorkspace.pages), as for every page.
const keysOf = (o) => Object.keys(o);
const fieldMode = { type: String, enum: keysOf(FIELD_MODES), default: "HIDDEN" };
const externalSchema = new Schema(
  {
    url: { type: String, required: true, maxlength: 2048 },
    // Host and path: one registration per brand (cleared when archived).
    urlKey: String,
    description: { type: String, trim: true, maxlength: 500, default: "" },
    objective: { type: String, enum: keysOf(EXTERNAL_OBJECTIVES), default: "PHYSICAL" },
    currency: { type: String, uppercase: true, default: "DZD" },
    checkoutOwner: { type: String, enum: keysOf(CHECKOUT_OWNERS), default: "ERP" },
    pricingOwner: { type: String, enum: keysOf(PRICING_OWNERS), default: "ERP" },
    allowedOrigins: [String],
    shipping: {
      enabled: { type: Boolean, default: true },
      home: { type: Boolean, default: true },
      desk: { type: Boolean, default: true },
      // Empty: every wilaya served by the organization.
      wilayas: [String],
      // Page fees replacing the agency rate ("*": every wilaya).
      overrides: [new Schema({ wilayaCode: String, home: { type: Number, min: 0 }, desk: { type: Number, min: 0 } }, { _id: false })],
      free: {
        mode: { type: String, enum: keysOf(FREE_SHIPPING_MODES), default: "NONE" },
        minimum: { type: Number, min: 0 },
      },
      unknownFee: { type: String, enum: keysOf(UNKNOWN_FEE_MODES), default: "CONFIRM" },
    },
    fields: {
      shop: fieldMode,
      email: fieldMode,
      address: { ...fieldMode, default: "OPTIONAL" },
      notes: { ...fieldMode, default: "OPTIONAL" },
      custom: [
        new Schema(
          {
            key: { type: String, match: /^[a-z][a-z0-9_]{0,39}$/, required: true },
            label: { type: String, trim: true, maxlength: 80, required: true },
            type: { type: String, enum: keysOf(CUSTOM_FIELD_TYPES), default: "TEXT" },
            required: { type: Boolean, default: false },
            options: [String],
          },
          { _id: false },
        ),
      ],
    },
    // Employee who receives the cash-on-delivery orders to confirm.
    confirmationAssignee: actorSchema,
    tracking: {
      // SKIPPED: the page works without Meta.
      choice: { type: String, enum: ["CONNECTED", "SKIPPED"], default: "SKIPPED" },
      ownership: { type: String, enum: keysOf(TRACKING_OWNERS), default: "ERP" },
      consentRequired: { type: Boolean, default: true },
      events: [
        new Schema(
          {
            name: { type: String, enum: TRACKING_EVENT_NAMES, required: true },
            enabled: { type: Boolean, default: true },
            owner: { type: String, enum: ["ERP", "EXTERNAL"], default: "ERP" },
          },
          { _id: false },
        ),
      ],
    },
    prompt: {
      technology: { type: String, enum: keysOf(TARGET_TECHNOLOGIES), default: "AUTO" },
      repositoryUrl: { type: String, maxlength: 300, default: "" },
      instructions: { type: String, maxlength: 4000, default: "" },
      // The user's edited version; empty means the generated prompt.
      custom: { type: String, maxlength: 120000 },
      // Fingerprint of the generated prompt the edits started from.
      customBase: String,
      customAt: Date,
      customBy: actorSchema,
    },
    // Registered before external pages existed: the connected website keeps
    // the historical contract of /config until the page is edited here.
    adopted: { type: Boolean, default: false },
    // Increases with every configuration change.
    version: { type: Number, default: 1 },
    setupStep: { type: Number, default: 1 },
    setupCompletedAt: Date,
    activatedAt: Date,
    pausedAt: Date,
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
    kind: { type: String, enum: ["STUDIO", "BUILTIN", "EXTERNAL"], default: "STUDIO" },
    builtinKey: String,
    external: { type: externalSchema, default: undefined },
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
landingPageSchema.index(
  { organizationId: 1, brandCode: 1, "external.urlKey": 1 },
  { unique: true, partialFilterExpression: { "external.urlKey": { $type: "string" } } },
);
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
      // Reported by external pages only.
      sessions: { type: Number, default: 0 },
      productViews: { type: Number, default: 0 },
    },
    { timestamps: true },
  ).index({ landingPageId: 1, day: 1 }, { unique: true }),
);

// Compact activity log of an external page's API requests. It never holds a
// request body, customer data or a credential, and expires by itself.
export const INTAKE_LOG_DAYS = 14;
export const IntakeLog = scopedModel(
  "IntakeLog",
  new Schema(
    {
      landingPageId: { type: Schema.Types.ObjectId, required: true },
      at: { type: Date, default: Date.now },
      // SELF_TEST: started from the ERP. CONNECTION: a request of the website
      // that changed nothing. PRODUCTION: it changed recorded data.
      kind: { type: String, enum: ["SELF_TEST", "CONNECTION", "PRODUCTION"], required: true },
      endpoint: { type: String, maxlength: 40 },
      method: { type: String, maxlength: 7 },
      path: { type: String, maxlength: 120 },
      status: Number,
      ms: Number,
      requestId: { type: String, maxlength: 40 },
      code: { type: String, maxlength: 40 },
      error: { type: String, maxlength: 200 },
    },
    { versionKey: false },
  )
    .index({ landingPageId: 1, at: -1 })
    .index({ at: 1 }, { expireAfterSeconds: INTAKE_LOG_DAYS * 86400 }),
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
