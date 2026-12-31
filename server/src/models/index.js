import mongoose from "mongoose";
import { actorSchema } from "./security.js";
import { tenantScoped } from "../core/tenancy/plugin.js";
import { orderWorkflowSchema } from "../modules/workflows/model.js";
import { PRODUCT_TYPES } from "../../../shared/workflows.js";
import { trackingSchema, imageSchema } from './tracking.js';
import { CONFIRMATION_STATUSES } from "../../../shared/confirmation.js";
import {
  BUSINESS_TYPES,
  STATUSES,
  PAYMENT_METHODS,
  DELIVERY_TYPES,
} from "../constants.js";
const { Schema } = mongoose;
const money = { type: Number, required: true, min: 0 };
// Brand code of an organization brand. The legacy workspace's brands are
// LOGIX and TAMQO, so every historical value stays valid; routes validate
// codes against the organization's brands.
const brandCode = { type: String, uppercase: true, trim: true, maxlength: 30, required: true };
const ref = (name) => ({
  type: Schema.Types.ObjectId,
  ref: name,
  required: true,
});
// Every model created here is organization-owned: the tenant plugin adds the
// immutable organizationId and scopes every query to the active organization.
const create = (name, fields, indexes = []) => {
  const s = new Schema(fields, {
    timestamps: true,
    optimisticConcurrency: true,
  });
  s.plugin(tenantScoped);
  for (const [key, options] of indexes) s.index(key, options);
  return mongoose.model(name, s);
};
const catalog = {
  name: { type: String, required: true, trim: true },
  price: money,
  active: { type: Boolean, default: true },
  sortOrder: { type: Number, default: 0 },
};
export const TamqoPlan = create("TamqoPlan", {
  ...catalog,
  durationDays: { type: Number, min: 1, required: true },
});
export const LogixProduct = create("LogixProduct", catalog);
export const OrderSource = create(
  "OrderSource",
  {
    name: { type: String, required: true, trim: true },
    active: { type: Boolean, default: true },
    isDefault: { type: Boolean, default: false },
    sortOrder: { type: Number, default: 0 },
  },
  [
    [
      { organizationId: 1, isDefault: 1 },
      { unique: true, partialFilterExpression: { isDefault: true } },
    ],
  ],
);
export const Wilaya = create(
  "Wilaya",
  {
    agencyId: { type: String, required: true },
    name: { type: String, required: true },
    homeShippingPrice: money,
    deskShippingPrice: money,
    active: { type: Boolean, default: true },
  },
  [[{ organizationId: 1, agencyId: 1 }, { unique: true }]],
);
export const ExpenseCategory = create(
  "ExpenseCategory",
  {
    business: brandCode,
    name: { type: String, required: true },
    active: { type: Boolean, default: true },
    sortOrder: { type: Number, default: 0 },
  },
  [[{ organizationId: 1, business: 1, name: 1 }, { unique: true }]],
);
export const Customer = create(
  "Customer",
  {
    name: { type: String, required: true },
    phoneA: { type: String, required: true },
    normalizedPhone: { type: String, required: true },
    phoneB: String,
    normalizedPhoneB: String,
  },
  [
    [{ name: 1 }, {}],
    [{ organizationId: 1, normalizedPhone: 1 }, { unique: true }],
  ],
);
const itemSchema = new Schema(
  {
    business: brandCode,
    type: { type: String, enum: ["PLAN", "PRODUCT"], required: true },
    catalogItemId: { type: Schema.Types.ObjectId, required: true },
    name: { type: String, required: true },
    unitPrice: money,
    quantity: { type: Number, required: true, min: 1 },
    subtotal: money,
    durationDays: Number,
    isRenewal: { type: Boolean, default: false },
    specifications: { type: String, maxlength: 1000, default: '' },
    // Universal catalog snapshot (absent on legacy items: Logix products are
    // customized physical products, Tamqo plans are subscriptions).
    productType: { type: String, enum: PRODUCT_TYPES },
    sku: String,
    unitCost: { type: Number, min: 0 },
    requiresShipping: Boolean,
    requiresProduction: Boolean,
  },
  { _id: false },
);
export const ImportMapping = create(
  "ImportMapping",
  {
    normalizedValue: {
      type: String,
      required: true,
      trim: true,
      maxlength: 500,
    },
    originalValue: { type: String, required: true, trim: true, maxlength: 500 },
    items: { type: [itemSchema], required: true },
    createdBy: { type: actorSchema, immutable: true },
    updatedBy: actorSchema,
  },
  [[{ organizationId: 1, normalizedValue: 1 }, { unique: true }]],
);
const historySchema = new Schema(
  {
    status: { type: String, enum: STATUSES },
    at: Date,
    actor: Schema.Types.Mixed,
  },
  { _id: false },
);
// Acquisition data of an order received automatically from a connected landing
// page. Attribution and hashed matching keys are kept only with marketing
// consent; the tracking destination is frozen at intake so later profile
// changes never reroute a pending order.
const acquisitionSchema = new Schema(
  {
    // LANDING_PAGE: a request to confirm by phone. EXTERNAL_CHECKOUT: an
    // order already paid online on an external website; it never enters the
    // telephone confirmation queue.
    channel: { type: String, enum: ["LANDING_PAGE", "EXTERNAL_CHECKOUT"], required: true },
    intent: { type: String, enum: ["ORDER", "LEAD"] },
    currency: String,
    // Order of an external checkout. Payment, fulfillment and subscription
    // activation are recorded independently of the ERP order status.
    externalOrder: {
      id: String,
      paymentStatus: { type: String, enum: ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"] },
      paymentMethod: String,
      paymentReference: String,
      paidAt: Date,
      deliveredAt: Date,
      cancelledAt: Date,
      lastSyncAt: Date,
    },
    subscription: { reference: String, activatedAt: Date, expiresAt: Date },
    business: String,
    landingPageId: Schema.Types.ObjectId,
    landingPageName: String,
    landingVersion: String,
    intakeKey: String,
    intakeFingerprint: String,
    receivedAt: Date,
    productKeys: [String],
    consent: { type: Boolean, default: false },
    attribution: {
      utm_source: String,
      utm_medium: String,
      utm_campaign: String,
      utm_content: String,
      utm_term: String,
      fbclid: String,
      campaign_id: String,
      adset_id: String,
      ad_id: String,
      placement: String,
      lp_variant: String,
      eventSourceUrl: String,
    },
    // SHA-256 values only, plus the identifiers Meta requires unhashed.
    matching: {
      ph: String,
      fn: String,
      ln: String,
      country: String,
      clientIp: String,
      userAgent: String,
      fbp: String,
      fbc: String,
    },
    matchingExpiresAt: Date,
    tracking: {
      profileId: Schema.Types.ObjectId,
      profileName: String,
      datasetId: String,
      rules: [{ _id: false, milestone: String, eventName: String, enabled: Boolean }],
    },
    telegramDestinationIds: [String],
    // Published landing-page version the order came from (studio pages).
    landingVersionId: Schema.Types.ObjectId,
    landingVersionNumber: Number,
    // ERP ad-set association of the page when the order arrived (never
    // rewritten when the association changes later).
    adAssociation: {
      associationId: Schema.Types.ObjectId,
      adAccountId: String,
      campaignId: String,
      campaignName: String,
      adSetId: String,
      adSetName: String,
    },
    // CONFIGURED_AD_SET | OTHER_AD_SET | UNASSOCIATED_AD |
    // AD_CLICK_UNKNOWN_AD_SET | NO_AD_SIGNAL | UNKNOWN (no consent)
    attributionMatch: String,
  },
  { _id: false },
);
const confirmationEntrySchema = new Schema(
  {
    status: { type: String, enum: CONFIRMATION_STATUSES },
    at: { type: Date, default: Date.now },
    actor: actorSchema,
    via: { type: String, enum: ["CRM", "TELEGRAM", "SYSTEM"], default: "CRM" },
    note: { type: String, maxlength: 1000 },
    callbackAt: Date,
  },
  { _id: false },
);
const confirmationSchema = new Schema(
  {
    status: { type: String, enum: CONFIRMATION_STATUSES, default: "NEW" },
    attempts: { type: Number, default: 0 },
    lastContactAt: Date,
    callbackAt: Date,
    assignee: actorSchema,
    assignedAt: Date,
    // Telephone confirmation evidence. Never inferred from Order.status.
    method: { type: String, enum: ["PHONE"] },
    confirmedAt: Date,
    confirmedBy: actorSchema,
    confirmedVia: String,
    note: { type: String, maxlength: 1000 },
    verifiedValue: Number,
    currency: String,
    closedAt: Date,
    duplicateOf: { type: Schema.Types.ObjectId, ref: "Order" },
    duplicateOfNumber: String,
    history: [confirmationEntrySchema],
  },
  { _id: false },
);
// Shopify COD order linked to the canonical ERP order. Created exactly once
// by the Shopify sync worker; Shopify stays authoritative for its own record.
const shopifySchema = new Schema(
  {
    status: {
      type: String,
      enum: ["NOT_CONFIGURED", "NOT_MAPPED", "PENDING", "IN_PROGRESS", "SYNCED", "FAILED"],
    },
    attempts: { type: Number, default: 0 },
    nextAttemptAt: Date,
    lockUntil: Date,
    lockToken: String,
    draftOrderId: String,
    orderId: String,
    orderName: String,
    financialStatus: String,
    cancelledAt: Date,
    totalPrice: Number,
    currency: String,
    variantIds: [String],
    lastSyncedAt: Date,
    lastError: { type: String, maxlength: 500 },
  },
  { _id: false },
);
function shippingRequired() {
  const order = typeof this.ownerDocument === "function" ? this.ownerDocument() : this;
  return order?.requiresShipping !== false;
}
export const Order = create(
  "Order",
  {
    orderNumber: {
      type: String,
      unique: true,
      required: true,
      immutable: true,
    },
    createdBy: { type: actorSchema, immutable: true },
    lastUpdatedBy: actorSchema,
    customerId: ref("Customer"),
    customer: {
      name: String,
      phoneA: String,
      phoneB: String,
      normalizedPhone: String,
      normalizedPhoneB: String,
    },
    // False when no item needs shipping (digital products, services,
    // subscriptions). Absent on legacy orders, which always ship.
    requiresShipping: Boolean,
    location: {
      wilayaId: { ...ref("Wilaya"), required: shippingRequired },
      wilayaName: String,
      agencyId: String,
      commune: String,
      address: String,
    },
    note: String,
    tracking: { type: trackingSchema, default: undefined },
    images: { type: [imageSchema], default: [] },
    source: { id: ref("OrderSource"), name: String },
    businessType: { type: String, enum: BUSINESS_TYPES, required: true },
    items: { type: [itemSchema], required: true },
    tamqoRevenue: money,
    logixRevenue: money,
    // Generalized revenue: one allocation per brand. Product revenue of the
    // order equals the sum of allocations; delivery is never allocated here.
    brandCodes: [{ type: String, uppercase: true }],
    revenueAllocations: [
      new Schema(
        { brandCode: { type: String, uppercase: true }, amount: Number },
        { _id: false },
      ),
    ],
    productRevenue: money,
    deliveryCharged: money,
    totalOrderValue: money,
    delivery: {
      agencyId: { type: Schema.Types.ObjectId, ref: "DeliveryAgency" },
      agencyName: String,
      charged: Number,
      type: { type: String, enum: DELIVERY_TYPES, required: shippingRequired },
      exchange: Boolean,
      // ABEX pickup office chosen for a stop-desk order. Optional: when it is
      // absent the integration resolves the office from the commune.
      pickupHubId: String,
      pickupHubName: String,
    },
    payment: {
      method: { type: String, enum: PAYMENT_METHODS, required: true },
      amountPaidOnline: money,
      amountToCollect: money,
      amountCollected: { type: Number, default: 0, min: 0 },
    },
    tamqoActivatedAt: Date,
    // Configurable workflow state (organizations other than the legacy
    // workspace, whose production engine stays in `tracking`).
    workflow: { type: orderWorkflowSchema, default: undefined },
    fulfillmentStatus: {
      type: String,
      enum: ["UNFULFILLED", "IN_PROGRESS", "READY", "SHIPPED", "FULFILLED", "CANCELLED", "RETURNED"],
    },
    acquisition: { type: acquisitionSchema, default: undefined },
    confirmation: { type: confirmationSchema, default: undefined },
    shopify: { type: shopifySchema, default: undefined },
    // True while an automatically received order awaits telephone
    // confirmation. Held orders stay out of the operational Orders section,
    // production, courier synchronization and sales statistics.
    confirmationHold: Boolean,
    status: { type: String, enum: STATUSES, default: "NEW" },
    statusHistory: [historySchema],
    originalData: { type: Schema.Types.Mixed, immutable: true },
    importBatchId: { type: Schema.Types.ObjectId, ref: "ImportBatch" },
    importFingerprint: { type: String },
    importedAt: Date,
    revision: { type: Number, default: 0 },
    deletedAt: Date,
    deletedBy: actorSchema,
    deleteReason: { type: String, maxlength: 2000 },
    refundedAmount: { type: Number, default: 0, min: 0 },
    refunds: [{
      amount: money,
      allocations: { LOGIX: { type: Number, default: 0, min: 0 }, TAMQO: { type: Number, default: 0, min: 0 } },
      // Generalized allocation of the refund by brand (sums to amount).
      brandAllocations: [new Schema({ brandCode: String, amount: Number }, { _id: false })],
      note: { type: String, maxlength: 2000 },
      createdAt: { type: Date, default: Date.now },
      createdBy: actorSchema,
    }],
  },
  [
    [{ "createdBy.userId": 1, createdAt: -1 }, {}],
    [{ createdAt: -1, _id: -1 }, {}],
    [{ status: 1, createdAt: -1 }, {}],
    [{ updatedAt: 1 }, {}],
    [{ 'tracking.stage': 1, createdAt: -1, _id: -1 }, {}],
    [{ 'tracking.designerId': 1, 'tracking.stage': 1 }, {}],
    [{ 'tracking.productionId': 1, 'tracking.stage': 1 }, {}],
    [{ 'tracking.important': 1, createdAt: 1, _id: 1 }, {}],
    [{ 'images.public_id': 1 }, { sparse: true }],
    [{ businessType: 1, createdAt: -1 }, {}],
    [{ "source.id": 1, createdAt: -1 }, {}],
    [{ "customer.normalizedPhone": 1 }, {}],
    [{ customerId: 1, createdAt: 1 }, {}],
    [{ "location.wilayaId": 1, createdAt: -1 }, {}],
    [{ "location.commune": 1 }, {}],
    [{ "items.business": 1, createdAt: -1 }, {}],
    [{ "items.catalogItemId": 1 }, {}],
    [{ organizationId: 1, brandCodes: 1, createdAt: -1 }, {}],
    [{ organizationId: 1, "workflow.stage": 1, createdAt: -1 }, { partialFilterExpression: { "workflow.stage": { $exists: true } } }],
    [{ importBatchId: 1 }, { sparse: true }],
    [{ organizationId: 1, importFingerprint: 1 }, { unique: true, partialFilterExpression: { importFingerprint: { $type: "string" } } }],
    [{ "acquisition.intakeKey": 1 }, { unique: true, partialFilterExpression: { "acquisition.intakeKey": { $type: "string" } } }],
    [{ "acquisition.channel": 1, createdAt: -1 }, { partialFilterExpression: { "acquisition.channel": { $exists: true } } }],
    [{ "confirmation.status": 1, createdAt: -1 }, { sparse: true }],
    [{ "shopify.status": 1, "shopify.nextAttemptAt": 1 }, { sparse: true }],
    [{ "shopify.orderId": 1 }, { sparse: true }],
  ],
);
export const OrderEvent = create(
  "OrderEvent",
  {
    orderId: ref("Order"),
    kind: {
      type: String,
      enum: [
        "CREATED",
        "STATUS",
        "EDITED",
        "ACTIVATED",
        "PAYMENT",
        "SHIPMENT",
        "IMPORT",
        "DELETED",
        "REFUND",
        "CONFIRMATION",
        "INTEGRATION",
      ],
      required: true,
    },
    type: String,
    fromStatus: String,
    toStatus: String,
    actor: Schema.Types.Mixed,
    source: { type: String, default: "INTERNAL" },
    message: String,
    data: Schema.Types.Mixed,
  },
  [[{ orderId: 1, createdAt: 1 }, {}]],
);
export const Shipment = create("Shipment", {
  orderId: { ...ref("Order"), unique: true },
  agencyId: { type: Schema.Types.ObjectId, ref: "DeliveryAgency", index: true },
  agencyName: String,
  provider: { type: String, default: "PROCOLIS" },
  origin: {
    type: String,
    enum: ["DELIVERY_PROVIDER", "EXCEL_IMPORT"],
    default: "DELIVERY_PROVIDER",
  },
  tracking: { type: String, unique: true, sparse: true, maxlength: 150 },
  trackingKey: {
    type: String,
    unique: true,
    sparse: true,
    maxlength: 150,
    select: false,
  },
  externalId: String,
  providerParcelId: String,
  providerWorkflowId: String,
  providerStateId: String,
  providerStatusMapped: Boolean,
  status: String,
  providerStatus: String,
  providerSituationId: String,
  messageRetour: String,
  syncStatus: {
    type: String,
    enum: ["PENDING", "SYNCED", "ERROR"],
    default: "PENDING",
  },
  lastSyncedAt: Date,
  providerCreatedAt: Date,
  providerUpdatedAt: Date,
  lastObservation: Schema.Types.Mixed,
  lastError: String,
  // Structured form of lastError: { code, message, field, action, ... }.
  lastErrorInfo: Schema.Types.Mixed,
  // ABEX pickup office the parcel was created for (pickup-point only).
  pickupHubId: String,
  pickupHubName: String,
  sanitizedProviderData: Schema.Types.Mixed,
  creationAttemptedAt: Date,
  providerAccepted: { type: Boolean, default: false },
  uncertain: { type: Boolean, default: false },
  lockUntil: Date,
  readinessLockToken: String,
  pendingReadinessStateId: String,
  pendingReadinessAt: Date,
  importBatchId: { type: Schema.Types.ObjectId, ref: "ImportBatch" },
  importRowNumber: Number,
}, [
  [{ updatedAt: 1 }, {}],
  [{ agencyId: 1, providerParcelId: 1 }, {
    unique: true,
    partialFilterExpression: { provider: "ABEX", providerParcelId: { $type: "string" } },
  }],
]);
export const Expense = create(
  "Expense",
  {
    business: brandCode,
    title: { type: String, required: true },
    description: { type: String, default: "" },
    date: { type: Date, default: Date.now },
    createdBy: { type: actorSchema, immutable: true },
    updatedBy: actorSchema,
    categoryId: { type: Schema.Types.ObjectId, ref: "ExpenseCategory" },
    category: String,
    amount: money,
    expenseDate: { type: Date, default: Date.now },
    paymentMethod: {
      type: String,
      enum: ["CASH", "BANK", "CARD", "ONLINE"],
      default: "CASH",
    },
    note: String,
    systemGenerated: { type: Boolean, default: false },
    sourceType: String,
    sourceOrderId: { type: Schema.Types.ObjectId, ref: "Order" },
    sourceOrderDeletedAt: Date,
    sourceTracking: { type: String, maxlength: 150 },
    sourceKey: { type: String, maxlength: 300 },
    sourceGroupKey: { type: String, maxlength: 250 },
    importBatchId: { type: Schema.Types.ObjectId, ref: "ImportBatch" },
  },
  [
    [{ business: 1, expenseDate: -1 }, {}],
    [{ business: 1, date: -1 }, {}],
    [{ "createdBy.userId": 1, date: -1 }, {}],
    [{ categoryId: 1 }, {}],
    [{ paymentMethod: 1 }, {}],
    [{ organizationId: 1, sourceKey: 1 }, { unique: true, partialFilterExpression: { sourceKey: { $type: "string" } } }],
    [
      { sourceType: 1, sourceOrderId: 1, business: 1 },
      {
        unique: true,
        partialFilterExpression: {
          systemGenerated: true,
          sourceType: "DELIVERY_FAILURE_FEE",
        },
      },
    ],
  ],
);
export const ImportBatch = create(
  "ImportBatch",
  {
    filename: { type: String, required: true, trim: true, maxlength: 255 },
    fileType: { type: String, enum: ["xls", "xlsx"], required: true },
    fileHash: { type: String, required: true },
    importedBy: { type: actorSchema, required: true, immutable: true },
    businesses: [{ type: String, uppercase: true }],
    totalRows: { type: Number, required: true, min: 0 },
    importedRows: { type: Number, default: 0, min: 0 },
    updatedRows: { type: Number, default: 0, min: 0 },
    ignoredRows: { type: Number, default: 0, min: 0 },
    duplicateRows: { type: Number, default: 0, min: 0 },
    invalidRows: { type: Number, default: 0, min: 0 },
    returnedRows: { type: Number, default: 0, min: 0 },
    cancelledRows: { type: Number, default: 0, min: 0 },
    feesCreated: { type: Number, default: 0, min: 0 },
    feeAmount: { ...money, default: 0 },
    status: {
      type: String,
      enum: ["PROCESSING", "COMPLETED", "PARTIAL", "FAILED"],
      default: "PROCESSING",
    },
    failures: [
      new Schema(
        {
          rowNumber: Number,
          tracking: String,
          message: String,
        },
        { _id: false },
      ),
    ],
  },
  [
    [{ createdAt: -1 }, {}],
    [{ businesses: 1, createdAt: -1 }, {}],
    [{ "importedBy.userId": 1, createdAt: -1 }, {}],
  ],
);
export const Sale = create(
  "Sale",
  {
    fullName: { type: String, required: true, trim: true },
    phoneNumber: { type: String, required: true, trim: true },
    address: { type: String, default: "", trim: true },
    amount: money,
    quantity: { type: Number, required: true, min: 1, default: 1 },
    business: brandCode,
    catalogItemId: { type: Schema.Types.ObjectId, required: true },
    itemName: { type: String, required: true },
    saleDate: { type: Date, default: Date.now },
    createdBy: { type: actorSchema, immutable: true },
    updatedBy: actorSchema,
  },
  [
    [{ business: 1, saleDate: -1, _id: -1 }, {}],
    [{ "createdBy.userId": 1, saleDate: -1, _id: -1 }, {}],
    [{ catalogItemId: 1, saleDate: -1 }, {}],
    [{ phoneNumber: 1, saleDate: -1 }, {}],
  ],
);
export const Counter = mongoose.model(
  "Counter",
  new Schema({ _id: String, value: { type: Number, default: 0 } }),
);
export const SettingLock = mongoose.model(
  "SettingLock",
  new Schema({ _id: String, version: Number }),
);
export const configModels = {
  plans: TamqoPlan,
  products: LogixProduct,
  sources: OrderSource,
  wilayas: Wilaya,
  "expense-categories": ExpenseCategory,
};
