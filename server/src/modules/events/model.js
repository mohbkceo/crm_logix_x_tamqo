import mongoose from "mongoose";
import { tenantScoped } from "../../core/tenancy/plugin.js";
import { actorSchema } from "../../models/security.js";

const { Schema } = mongoose;

// Standardized business events. Published inside the transaction that
// changes the record, so an event exists exactly when the change commits.
export const EVENT_TYPES = Object.freeze([
  "order.created",
  "order.confirmed",
  "order.cancelled",
  "order.refunded",
  "payment.received",
  "workflow.stage.changed",
  "fulfillment.completed",
  "shipment.created",
  "shipment.delivered",
  "shipment.returned",
  "subscription.activated",
  "subscription.expired",
  "customer.created",
]);

const eventSchema = new Schema(
  {
    type: { type: String, enum: EVENT_TYPES, required: true },
    orderId: { type: Schema.Types.ObjectId, ref: "Order" },
    customerId: { type: Schema.Types.ObjectId, ref: "Customer" },
    data: { type: Schema.Types.Mixed, default: {} },
    occurredAt: { type: Date, default: Date.now },
    status: { type: String, enum: ["PENDING", "PROCESSING", "DONE", "FAILED"], default: "PENDING" },
    attempts: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, default: Date.now },
    lockedUntil: Date,
    lastError: { type: String, maxlength: 500 },
    processedAt: Date,
    expiresAt: Date,
  },
  { timestamps: true },
);
eventSchema.plugin(tenantScoped);
eventSchema.index({ status: 1, nextAttemptAt: 1 });
eventSchema.index({ organizationId: 1, type: 1, createdAt: -1 });
eventSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const DomainEvent = mongoose.model("DomainEvent", eventSchema);

export const CONDITION_OPERATORS = Object.freeze(["eq", "neq", "in", "nin", "exists", "gt", "gte", "lt", "lte"]);
export const ACTION_TYPES = Object.freeze(["WEBHOOK", "TELEGRAM_MESSAGE", "META_CONVERSION", "ASSIGN_MEMBER", "ORDER_NOTE"]);

const automationSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    trigger: { type: String, enum: EVENT_TYPES, required: true },
    conditions: [
      new Schema(
        {
          field: { type: String, required: true, match: /^[a-zA-Z][a-zA-Z0-9_.]{0,79}$/ },
          operator: { type: String, enum: CONDITION_OPERATORS, required: true },
          value: Schema.Types.Mixed,
        },
        { _id: false },
      ),
    ],
    actions: {
      type: [
        new Schema(
          { type: { type: String, enum: ACTION_TYPES, required: true }, config: { type: Schema.Types.Mixed, default: {} } },
          { _id: false },
        ),
      ],
      validate: (v) => v.length > 0 && v.length <= 10,
    },
    active: { type: Boolean, default: true },
    runs: { type: Number, default: 0 },
    failures: { type: Number, default: 0 },
    lastRunAt: Date,
    lastError: { type: String, maxlength: 500 },
    createdBy: actorSchema,
    updatedBy: actorSchema,
  },
  { timestamps: true, optimisticConcurrency: true },
);
automationSchema.plugin(tenantScoped);
automationSchema.index({ organizationId: 1, trigger: 1, active: 1 });
export const Automation = mongoose.model("Automation", automationSchema);

// One row per executed action: makes every action idempotent across worker
// restarts and retries.
const runSchema = new Schema(
  {
    key: { type: String, required: true },
    automationId: { type: Schema.Types.ObjectId, ref: "Automation" },
    eventId: { type: Schema.Types.ObjectId, ref: "DomainEvent" },
    action: String,
    status: { type: String, enum: ["DONE", "FAILED", "SKIPPED"] },
    detail: { type: String, maxlength: 500 },
    expiresAt: { type: Date, default: () => new Date(Date.now() + 90 * 86400000) },
  },
  { timestamps: true },
);
runSchema.plugin(tenantScoped);
runSchema.index({ organizationId: 1, key: 1 }, { unique: true });
runSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const AutomationRun = mongoose.model("AutomationRun", runSchema);
