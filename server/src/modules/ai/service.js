import { BrandAiConfig } from "./models.js";
import { AppError } from "../../errors.js";
import { decryptCredentials } from "../../services/delivery/credentials.js";
import { LandingGeneration } from "../landing/models.js";

// The OpenAI credentials of exactly this brand, in the current organization.
// There is deliberately no fallback: a brand without its own valid
// configuration cannot generate, whatever other brands have configured.
export async function aiCredentialsFor(brandCode) {
  const config = await BrandAiConfig.findOne({ brandCode: String(brandCode).toUpperCase() })
    .select("+credential")
    .lean();
  if (!config?.hasKey || !config.credential || config.enabled === false)
    throw new AppError(
      `AI generation is unavailable for brand ${brandCode}: add its OpenAI API key in Settings → AI Configuration.`,
      409,
      "AI_NOT_CONFIGURED",
    );
  if (config.health?.status === "ERROR" && /invalid|revoked/i.test(config.health.message || ""))
    throw new AppError(
      `AI generation is unavailable for brand ${brandCode}: its OpenAI API key was rejected. Update it in Settings → AI Configuration.`,
      409,
      "AI_KEY_INVALID",
    );
  let key;
  try {
    key = decryptCredentials(config.credential).key;
  } catch {
    throw new AppError(`The stored OpenAI key of brand ${brandCode} cannot be read. Enter it again.`, 409, "AI_KEY_UNREADABLE");
  }
  delete config.credential;
  return { key, config };
}

const monthStart = (now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

// Generation cost of the brand this month: recorded cost of completed
// requests, estimate of pending ones, and recorded (or estimated) cost of
// failed requests that may have been billed.
export async function monthSpend(brandCode, now = new Date()) {
  const [row] = await LandingGeneration.aggregate([
    { $match: { brandCode, createdAt: { $gte: monthStart(now) }, mode: { $ne: "UPLOAD" } } },
    {
      $group: {
        _id: null,
        recorded: { $sum: { $ifNull: ["$cost.recordedUsd", 0] } },
        pending: {
          $sum: {
            $cond: [
              {
                $or: [
                  { $in: ["$status", ["PENDING", "GENERATING"]] },
                  { $and: [{ $eq: ["$status", "FAILED"] }, { $eq: ["$error.ambiguous", true] }] },
                ],
              },
              { $ifNull: ["$cost.estimatedUsd", 0] },
              0,
            ],
          },
        },
        images: { $sum: { $cond: [{ $eq: ["$status", "COMPLETED"] }, 1, 0] } },
        requests: { $sum: 1 },
      },
    },
  ]);
  return {
    recordedUsd: round(row?.recorded || 0),
    pendingUsd: round(row?.pending || 0),
    totalUsd: round((row?.recorded || 0) + (row?.pending || 0)),
    images: row?.images || 0,
    requests: row?.requests || 0,
    since: monthStart(now),
  };
}
const round = (v) => Math.round(v * 10000) / 10000;

export async function assertWithinLimit(config, additionalUsd) {
  if (config.monthlyLimitUsd == null) return;
  const spend = await monthSpend(config.brandCode);
  if (spend.totalUsd + (additionalUsd || 0) > config.monthlyLimitUsd)
    throw new AppError(
      `This would exceed the brand's monthly AI limit of $${config.monthlyLimitUsd} (used this month: about $${spend.totalUsd.toFixed(2)}, this request: about $${(additionalUsd || 0).toFixed(2)}). Raise the limit in Settings → AI Configuration.`,
      409,
      "AI_LIMIT_REACHED",
    );
}
