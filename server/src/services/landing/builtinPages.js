import path from "node:path";
import { createHmac, timingSafeEqual } from "node:crypto";
import { MetaWorkspace } from "../../models/meta.js";
import { config } from "../../config.js";
import { DEFAULT_CONVERSION_RULES } from "../../../../shared/confirmation.js";
import { withTrackingWorkspace } from "../intake/intakeService.js";

// Landing pages whose source lives in this repository (landing-pages/<key>).
// Presentation is fixed in code; tracking profile, events, product mappings,
// Shopify and Telegram routing stay dynamic in Settings → Meta Tracking.
const ROOT = path.resolve(import.meta.dirname, "../../../../landing-pages");
export const BUILTIN_PAGES = Object.freeze({
  "nfc-plaques": {
    key: "nfc-plaques",
    business: "LOGIX",
    name: "LogiX NFC plaques",
    mount: "/lp/nfc-plaques",
    dist: path.join(ROOT, "nfc-plaques", "dist"),
    config: path.join(ROOT, "nfc-plaques", "config"),
    // Product keys the page sends: <product>:<design>.
    productKeys: ["plaque:standard", "plaque:custom", "stand:standard", "stand:custom"],
  },
});

// Public origin of the landing pages. Defaults to the ERP origin.
export function publicOrigin() {
  const raw = process.env.LANDING_PUBLIC_ORIGIN || config.clientUrl;
  try {
    return new URL(String(raw).trim()).origin;
  } catch {
    return "http://127.0.0.1:4000";
  }
}
export const publishedUrl = (def) => `${publicOrigin()}${def.mount}/`;

// Registers each built-in page once, under a stable key. Existing settings
// (profile, mappings, rules) are never overwritten; only the published URL
// follows the deployment.
export async function ensureBuiltinPages() {
  for (const def of Object.values(BUILTIN_PAGES)) {
    const url = publishedUrl(def);
    await MetaWorkspace.updateOne(
      { _id: def.business },
      { $setOnInsert: { profiles: [], pages: [] } },
      { upsert: true },
    );
    const added = await MetaWorkspace.updateOne(
      { _id: def.business, "pages.builtinKey": { $ne: def.key } },
      {
        $push: {
          pages: {
            name: def.name,
            url,
            builtinKey: def.key,
            profileId: null,
            enabled: false,
            events: ["PageView", "ViewContent", "InitiateCheckout", "Lead"],
            intakeEnabled: false,
            landingVersion: "nfc-plaques-v1",
            products: [],
            telegramDestinationIds: [],
            shopifyEnabled: false,
            rules: DEFAULT_CONVERSION_RULES,
          },
        },
        $inc: { __v: 1 },
      },
    );
    if (!added.modifiedCount)
      await MetaWorkspace.updateOne(
        { _id: def.business, pages: { $elemMatch: { builtinKey: def.key, url: { $ne: url } } } },
        { $set: { "pages.$.url": url }, $inc: { __v: 1 } },
      );
  }
}

export async function findBuiltinPage(key) {
  const def = BUILTIN_PAGES[key];
  if (!def) return null;
  const workspace = await MetaWorkspace.findById(def.business).lean();
  const page = workspace?.pages?.find((p) => p.builtinKey === key);
  return page ? { def, ...(await withTrackingWorkspace({ workspace, page })) } : null;
}

// Signed tracking assignment given to a visitor when the page is rendered.
// The checkout returns it, so an order keeps the dataset the visitor's
// session started with even if an administrator switches profiles meanwhile.
export const ASSIGNMENT_TTL_MS = 48 * 3600000;
function assignmentKey() {
  const secret = process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY || process.env.SESSION_SECRET || "";
  return createHmac("sha256", secret).update("logix-landing-assignment-v1").digest();
}
export function signAssignment({ pageId, profileId, datasetId, issuedAt = Date.now() }) {
  const body = Buffer.from(JSON.stringify({ g: String(pageId), p: String(profileId), d: String(datasetId), t: issuedAt })).toString("base64url");
  const sig = createHmac("sha256", assignmentKey()).update(body).digest("base64url");
  return `${body}.${sig}`;
}
export function verifyAssignment(token, { pageId, now = Date.now() } = {}) {
  if (typeof token !== "string" || token.length > 600 || !/^[\w-]+\.[\w-]+$/.test(token)) return null;
  const [body, sig] = token.split(".");
  const expected = createHmac("sha256", assignmentKey()).update(body).digest();
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (data.g !== String(pageId) || !(now - data.t >= 0 && now - data.t <= ASSIGNMENT_TTL_MS)) return null;
    if (!/^[a-f\d]{24}$/i.test(data.p) || !/^\d{1,32}$/.test(data.d)) return null;
    return { profileId: data.p, datasetId: data.d, issuedAt: data.t };
  } catch {
    return null;
  }
}
