import mongoose from "mongoose";
import { tenantScoped } from "../../core/tenancy/plugin.js";
import { actorSchema } from "../../models/security.js";

const { Schema } = mongoose;

// AI configuration of one brand. Each brand uses its own OpenAI account:
// generation for a landing page always uses the configuration of the brand
// that owns the page, and never falls back to another brand's key. The key
// is stored encrypted (AES-256-GCM) and excluded from every query by default.
const schema = new Schema(
  {
    brandCode: { type: String, uppercase: true, required: true },
    provider: { type: String, enum: ["OPENAI"], default: "OPENAI" },
    credential: { type: String, select: false },
    hasKey: { type: Boolean, default: false },
    // Last characters only, to recognize the key ("…a1B2").
    keyHint: String,
    keyUpdatedAt: Date,
    model: { type: String, default: "gpt-image-2.6-sunburst", match: /^[a-z0-9.-]{3,60}$/ },
    quality: { type: String, enum: ["low", "medium", "high"], default: "medium" },
    // Optional monthly ceiling in USD (estimated + recorded generation cost).
    monthlyLimitUsd: { type: Number, min: 0, default: null },
    enabled: { type: Boolean, default: true },
    health: {
      status: { type: String, enum: ["UNVERIFIED", "OK", "ERROR"], default: "UNVERIFIED" },
      checkedAt: Date,
      message: String,
      models: [String],
    },
    updatedBy: actorSchema,
  },
  { timestamps: true, optimisticConcurrency: true },
);
schema.plugin(tenantScoped);
schema.index({ organizationId: 1, brandCode: 1 }, { unique: true });
export const BrandAiConfig = mongoose.model("BrandAiConfig", schema);
