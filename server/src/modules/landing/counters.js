import { withOrganization } from "../../core/tenancy/context.js";
import { LandingVisitDaily } from "./models.js";

// Anonymous daily counters per landing page: page views and checkout starts.
// No cookie, IP address or identifier is stored, so counting needs no
// advertising consent. Obvious crawlers and link previews are not counted.
const BOT = /bot|crawl|spider|slurp|facebookexternalhit|facebookcatalog|whatsapp|telegram|preview|headless|lighthouse|pingdom|uptime|monitor|curl|wget|python|axios|node-fetch|go-http/i;

export const dayKey = (date = new Date()) =>
  new Date(date.getTime() + 3600000).toISOString().slice(0, 10); // Africa/Algiers (UTC+01:00)

export const isAutomatedAgent = (agent) => BOT.test(String(agent || ""));

// Crawlers, link previews and prefetches are not people.
export function isAutomatedRequest(req) {
  const agent = String(req?.get?.("user-agent") || "");
  return !agent || BOT.test(agent) || req?.get?.("purpose") === "prefetch" || Boolean(req?.get?.("sec-purpose")?.includes("prefetch"));
}

export function countLandingEvent(organizationId, landingPageId, field, req) {
  if (!["visits", "checkoutStarts"].includes(field)) return;
  if (isAutomatedRequest(req)) return;
  withOrganization(organizationId, () =>
    LandingVisitDaily.updateOne(
      { landingPageId, day: dayKey() },
      { $inc: { [field]: 1 } },
      { upsert: true },
    ),
  ).catch(() => {});
}

// Counters reported by the server of an external page. Runs inside the
// page's organization.
export const countStatistics = (landingPageId, counts) =>
  LandingVisitDaily.updateOne({ landingPageId, day: dayKey() }, { $inc: counts }, { upsert: true });
