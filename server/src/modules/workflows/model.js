import mongoose from "mongoose";
import { tenantScoped } from "../../core/tenancy/plugin.js";
import { actorSchema } from "../../models/security.js";
import { MILESTONES, PRODUCT_TYPES } from "../../../../shared/workflows.js";
import { OPERATIONAL_ROLES } from "../../../../shared/tracking.js";

const { Schema } = mongoose;

const stageSchema = new Schema(
  {
    key: { type: String, required: true, match: /^[a-z][a-z0-9_]{1,39}$/ },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    milestone: { type: String, enum: MILESTONES, required: true },
    // Who may move an order out of this stage (any match authorizes; empty
    // means any member allowed to update the order).
    operationalRoles: [{ type: String, enum: OPERATIONAL_ROLES }],
    roleKeys: [String],
    teamId: { type: Schema.Types.ObjectId, ref: "Team" },
    requiredFields: [{ type: String, match: /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/ }],
    requiresProof: { type: Boolean, default: false },
    requiresApproval: { type: Boolean, default: false },
    requiresAssignee: { type: Boolean, default: false },
    deadlineHours: { type: Number, min: 1, max: 8760 },
    transitions: [String],
    // Corresponding stage of the legacy production engine, if any.
    legacyStage: String,
  },
  { _id: false },
);

// Workflow definitions are versioned and immutable: an edit creates a new
// version. Orders keep the version they started with.
const workflowSchema = new Schema(
  {
    key: { type: String, required: true, match: /^[a-z][a-z0-9_]{1,39}$/ },
    version: { type: Number, required: true, min: 1 },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    description: { type: String, trim: true, maxlength: 500, default: "" },
    productTypes: [{ type: String, enum: PRODUCT_TYPES }],
    // Applicable brands (empty: every brand).
    brandCodes: [{ type: String, uppercase: true }],
    stages: { type: [stageSchema], validate: (v) => v.length >= 2 },
    current: { type: Boolean, default: true },
    active: { type: Boolean, default: true },
    template: String,
    createdBy: actorSchema,
  },
  { timestamps: true },
);
workflowSchema.plugin(tenantScoped);
workflowSchema.index({ organizationId: 1, key: 1, version: 1 }, { unique: true });
workflowSchema.index(
  { organizationId: 1, key: 1 },
  { unique: true, partialFilterExpression: { current: true } },
);
export const Workflow = mongoose.model("Workflow", workflowSchema);

// Workflow state of one order (stored on the order).
export const orderWorkflowSchema = new Schema(
  {
    workflowId: { type: Schema.Types.ObjectId, ref: "Workflow" },
    key: String,
    version: Number,
    stage: String,
    milestone: { type: String, enum: MILESTONES },
    stageEnteredAt: Date,
    dueAt: Date,
    assignee: actorSchema,
    fields: { type: Schema.Types.Mixed, default: {} },
    history: [
      new Schema(
        {
          from: String,
          to: String,
          milestone: String,
          at: { type: Date, default: Date.now },
          actor: actorSchema,
          note: { type: String, maxlength: 1000 },
          proof: { type: String, maxlength: 1000 },
        },
        { _id: false },
      ),
    ],
  },
  { _id: false },
);
