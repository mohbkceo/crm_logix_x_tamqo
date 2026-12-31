import mongoose from "mongoose";
import { scoped, tenantScoped } from "../core/tenancy/plugin.js";

const { Schema } = mongoose;

// A tracking profile is one Meta dataset (web pixel) plus how the ERP may use
// it. The Conversions API token never lives here: it is stored encrypted in
// MetaSecret so this document can be returned to administrators as is.
const profileSchema = new Schema({
  name: String,
  accountId: String,
  pixelId: String,
  graphVersion: { type: String, default: "v27.0" },
  browserEnabled: { type: Boolean, default: true },
  serverEnabled: { type: Boolean, default: false },
  mode: { type: String, enum: ["PRODUCTION", "TEST"], default: "TEST" },
  testEventCode: String,
  domains: [String],
  disabled: { type: Boolean, default: false },
  hasCapiToken: { type: Boolean, default: false },
  tokenUpdatedAt: Date,
  // Conversions API delivery health (POST /{dataset}/events only). Never
  // derived from Marketing API reads, which a CAPI token cannot perform.
  health: {
    status: { type: String, enum: ["UNKNOWN", "OK", "ERROR", "UNVERIFIED"], default: "UNKNOWN" },
    checkedAt: Date,
    error: String,
    code: Number,
    subcode: Number,
    fbtraceId: String,
    // TEST_EVENT: explicit test event; DELIVERY: an outbox event.
    method: String,
  },
});

const productMappingSchema = new Schema(
  {
    // Landing-page product key, e.g. "plaque:standard".
    key: { type: String, required: true },
    label: String,
    catalogItemId: { type: Schema.Types.ObjectId, required: true },
    // ERP price for this offer. Empty means the ERP catalog price.
    unitPrice: Number,
    shopifyVariantId: String,
    // External landing pages only. Absent values keep the historical
    // behaviour: active, 1 to 100 units, catalog name and description.
    variantId: Schema.Types.ObjectId,
    // Omitted on existing pages and when inheriting the catalog default.
    subscriptionShipping: Boolean,
    description: { type: String, maxlength: 500 },
    images: { type: [String], default: undefined },
    minQuantity: { type: Number, min: 1 },
    maxQuantity: { type: Number, min: 1 },
    active: Boolean,
  },
  { _id: false },
);

const pageSchema = new Schema({
  name: String,
  // Stable key of a landing page whose source is in this repository
  // (landing-pages/<key>). Built-in pages are registered automatically.
  builtinKey: String,
  // "STUDIO" or "EXTERNAL": the integration record of a page managed in
  // Landing Pages. Absent: managed in Settings → Meta Tracking.
  managedBy: String,
  url: String,
  profileId: Schema.Types.ObjectId,
  // Meta workspace of the profile when it belongs to another brand whose
  // dataset is shared with this brand (MetaAssetGrant). Empty: own brand.
  profileWorkspaceId: String,
  enabled: Boolean,
  events: [String],
  // Order intake connection (server to server).
  intakeEnabled: { type: Boolean, default: false },
  landingVersion: String,
  sourceId: Schema.Types.ObjectId,
  products: { type: [productMappingSchema], default: [] },
  telegramDestinationIds: [String],
  shopifyEnabled: { type: Boolean, default: false },
  rules: [
    {
      _id: false,
      milestone: String,
      eventName: String,
      enabled: Boolean,
    },
  ],
  hasIntakeSecret: { type: Boolean, default: false },
  secretRotatedAt: Date,
  health: {
    lastConfigAt: Date,
    lastOrderAt: Date,
    // Signed requests of an external page, and its last verified order sync.
    lastRequestAt: Date,
    lastSyncAt: Date,
    lastTestOrderAt: Date,
    lastErrorAt: Date,
    lastError: String,
  },
});

const schema = new Schema(
  {
    // One workspace per brand. The legacy brands keep their historical keys
    // (LOGIX, TAMQO); other organizations use "<BRAND>:<organizationId>".
    _id: { type: String },
    // Brand code of the workspace (absent on legacy records: _id is the code).
    brandCode: { type: String, uppercase: true },
    profiles: [profileSchema],
    pages: [pageSchema],
    credential: { type: String, select: false },
    hasCredential: { type: Boolean, default: false },
    // Marketing API (asset discovery, insights) checks with the Marketing
    // token. Independent from Conversions API delivery.
    marketingHealth: {
      checkedAt: Date,
      checks: [
        {
          _id: false,
          key: String,
          label: String,
          status: { type: String, enum: ["OK", "ERROR", "SKIPPED"] },
          error: String,
          hint: String,
          code: Number,
          subcode: Number,
          fbtraceId: String,
        },
      ],
    },
  },
  { optimisticConcurrency: true },
);
schema.index({ "pages._id": 1 });
schema.index({ "profiles._id": 1 });
schema.plugin(tenantScoped);
export const MetaWorkspace = mongoose.model("MetaWorkspace", schema);
// Brand code of a Meta workspace document.
export const workspaceBrand = (workspace) => workspace?.brandCode || workspace?._id;

// Encrypted secrets keyed by the owning profile or page id.
// kind CAPI_TOKEN: a profile's Conversions API token.
// kind INTAKE_SECRET: a landing page's server-to-server signing secret.
export const MetaSecret = mongoose.model(
  "MetaSecret",
  scoped(
    new Schema(
      {
        _id: String,
        kind: { type: String, enum: ["CAPI_TOKEN", "INTAKE_SECRET"], required: true },
        business: String,
        encrypted: { type: String, required: true },
      },
      { timestamps: true },
    ),
  ),
);

// Centralized Meta conversion outbox. One document per logical event; the
// deterministic eventId is unique, so retries, restarts, repeated
// confirmations and concurrent requests cannot create a second event.
const eventSchema = new Schema(
  {
    eventId: { type: String, required: true, unique: true },
    eventName: { type: String, required: true },
    trigger: { type: String, required: true },
    origin: { type: String, default: "ERP_SERVER" },
    orderId: { type: Schema.Types.ObjectId, ref: "Order", required: true },
    orderNumber: String,
    business: String,
    landingPageId: Schema.Types.ObjectId,
    landingPageName: String,
    profileId: Schema.Types.ObjectId,
    datasetId: String,
    occurredAt: { type: Date, required: true },
    // Immutable server event body (without test code or token).
    payload: { type: Schema.Types.Mixed, immutable: true },
    state: {
      type: String,
      enum: ["PENDING", "PROCESSING", "ACCEPTED", "FAILED", "SUPPRESSED"],
      default: "PENDING",
    },
    suppressedReason: String,
    attempts: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, default: Date.now },
    lockedUntil: Date,
    lockToken: String,
    lastAttemptAt: Date,
    lastError: { type: String, maxlength: 500 },
    lastHttpStatus: Number,
    acceptedAt: Date,
    testEventCode: String,
    response: { eventsReceived: Number, fbtraceId: String },
  },
  { timestamps: true },
);
eventSchema.plugin(tenantScoped);
eventSchema.index({ state: 1, nextAttemptAt: 1 });
eventSchema.index({ orderId: 1 });
eventSchema.index({ business: 1, createdAt: -1 });
export const MetaEvent = mongoose.model("MetaEvent", eventSchema);

// Shopify webhook deliveries already processed (X-Shopify-Webhook-Id).
export const ShopifyWebhookDelivery = mongoose.model(
  "ShopifyWebhookDelivery",
  scoped(new Schema(
    {
      _id: String,
      topic: String,
      shopifyOrderId: String,
      expiresAt: { type: Date, default: () => new Date(Date.now() + 30 * 86400000) },
    },
    { timestamps: true },
  ).index({ expiresAt: 1 }, { expireAfterSeconds: 0 })),
);
