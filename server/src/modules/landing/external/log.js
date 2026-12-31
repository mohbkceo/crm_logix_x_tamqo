import { withOrganization } from "../../../core/tenancy/context.js";
import { MetaWorkspace } from "../../../models/meta.js";
import { IntakeLog, LandingPage } from "../models.js";

// Activity log and health of external pages. Bounded: entries expire after
// 14 days, and repeated identical requests are recorded once per minute, so
// a busy page (or someone guessing signatures) cannot fill the database.
const REPEAT_MS = 60000;
const recent = new Map();
function repeated(key, windowMs = REPEAT_MS) {
  const now = Date.now();
  if (now - (recent.get(key) || 0) < windowMs) return true;
  if (recent.size > 5000) recent.clear();
  recent.set(key, now);
  return false;
}
export const resetLogThrottle = () => recent.clear();

const clean = (text) =>
  String(text || "")
    .replace(/lpk_[\w-]+/g, "[secret]")
    .replace(/\+?\d[\d\s.-]{7,}\d/g, "[number]")
    .replace(/[^\s@]+@[^\s@]+/g, "[email]")
    .slice(0, 200) || undefined;

export async function recordRequest({ found, landingPageId, endpoint, method, path, status, ms, requestId, kind = "CONNECTION", error }) {
  const id = found?.landing?._id || landingPageId;
  if (!id) return;
  const production = kind === "PRODUCTION" && endpoint !== "events";
  if (kind !== "SELF_TEST" && !production && repeated(`${id}:${endpoint}:${status}:${error?.code || ""}`)) return;
  try {
    // A rejected signature names a page without proving anything about it:
    // it is recorded only when that external page exists.
    const landing = found?.landing || (await LandingPage.findOne({ _id: id, kind: "EXTERNAL" }).select("organizationId").lean());
    if (!landing) return;
    await withOrganization(landing.organizationId, async () => {
      await IntakeLog.create({
        landingPageId: id, kind, endpoint, method, path: String(path || "").slice(0, 120), status, ms, requestId,
        code: error?.code, error: clean(error?.reason || error?.message),
      });
      const failure = kind !== "SELF_TEST" && (status === 401 || status >= 500);
      const health = failure
        ? { lastErrorAt: new Date(), lastError: clean(error?.reason || error?.message) || `HTTP ${status}` }
        : kind !== "SELF_TEST" && status < 400 ? { lastRequestAt: new Date(), ...(endpoint === "testOrder" ? { lastTestOrderAt: new Date() } : {}) } : null;
      if (health)
        await MetaWorkspace.updateOne(
          { "pages._id": id },
          { $set: Object.fromEntries(Object.entries(health).map(([k, v]) => [`pages.$.health.${k}`, v])) },
        );
    });
  } catch {
    /* The log never affects a request. */
  }
}
