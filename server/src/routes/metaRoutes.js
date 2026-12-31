import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { MetaWorkspace, MetaSecret, MetaEvent, workspaceBrand } from "../models/meta.js";
import { scopedKey } from "../core/tenancy/context.js";
import { P, can, requireBusinesses } from "../authorization.js";
import { audit } from "../models/security.js";
import { assert } from "../errors.js";
import { TelegramSetting } from "../models/telegram.js";
import { OrderSource } from "../models/index.js";
import { catalogModelFor, catalogFilter } from "../services/catalogService.js";
import { issueIntakeSecret } from "../services/intake/intakeService.js";
import { shopifyConfigured } from "../services/shopify/shopifySync.js";
import { postEvents, profileToken, retryEvent, recordCapiHealth, DEFAULT_GRAPH_VERSION } from "../services/meta/metaEvents.js";
import { BUILTIN_PAGES, publishedUrl } from "../services/landing/builtinPages.js";
import { escapeRegex, pagination } from "../services/filters.js";
import { BROWSER_EVENTS, DEFAULT_CONVERSION_RULES, CONVERSION_MILESTONES, validateConversionRules } from "../../../shared/confirmation.js";
import {
  encryptCredentials,
  decryptCredentials,
} from "../services/delivery/credentials.js";
import { adoptIntegrationRecord } from "../modules/landing/service.js";
import { removeAdopted } from "../modules/landing/external/service.js";
import { metaRequest, graphGet, permissionHint } from "../services/metaGraph.js";

const id = z.string().regex(/^[0-9a-f]{24}$/);
const assetId = z
  .string()
  .trim()
  .regex(/^\d{1,32}$/, "Enter a numeric Meta asset ID.");
const accountId = z
  .string()
  .trim()
  .transform((value) => value.replace(/^act_/, ""))
  .pipe(assetId);
const name = z.string().trim().min(1).max(100);
const revision = z.number().int().min(-1);
const hostname = z.string().trim().toLowerCase().regex(/^(?=.{1,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$|^localhost$/, "Enter a domain such as www.example.com.");
const profile = z.object({
  name,
  accountId: z.union([accountId, z.literal(""), z.null()]).optional().transform((v) => v || ""),
  pixelId: assetId,
  graphVersion: z.string().regex(/^v\d{2}\.0$/).optional().default(DEFAULT_GRAPH_VERSION),
  browserEnabled: z.boolean().optional().default(true),
  serverEnabled: z.boolean().optional().default(false),
  mode: z.enum(["PRODUCTION", "TEST"]).optional().default("TEST"),
  testEventCode: z.string().trim().regex(/^[A-Za-z0-9_-]{0,40}$/).optional().default(""),
  domains: z.array(hostname).max(20).optional().default([]),
  disabled: z.boolean().optional().default(false),
}).refine((p) => p.mode !== "TEST" || !p.serverEnabled || p.testEventCode, "Test mode requires a Meta Test Event Code.");
const mapping = z.object({
  key: z.string().trim().regex(/^[\w:-]{1,80}$/, "Use letters, digits, colon or dash in product keys."),
  label: z.string().trim().max(120).optional().default(""),
  catalogItemId: id,
  unitPrice: z.number().finite().min(0).max(1e9).nullable().optional(),
  shopifyVariantId: z.string().trim().regex(/^\d{0,20}$/, "Enter the numeric Shopify variant ID.").optional().default(""),
});
const rules = z.array(z.object({
  milestone: z.enum(Object.keys(CONVERSION_MILESTONES)),
  eventName: z.string(),
  enabled: z.boolean(),
})).max(10);
const page = z
  .object({
    name,
    url: z
      .url()
      .max(2048)
      .transform((value) => {
        const url = new URL(value);
        assert(
          url.protocol === "https:" ||
            (url.protocol === "http:" &&
              ["localhost", "127.0.0.1"].includes(url.hostname)),
          "Enter an HTTPS page URL.",
        );
        assert(
          !url.username && !url.password && !url.search && !url.hash,
          "Use the page URL without credentials, query or fragment.",
        );
        return url.origin + (url.pathname.replace(/\/+$/, "") || "/");
      }),
    enabled: z.boolean(),
    profileId: id.nullable(),
    events: z
      .array(z.enum(BROWSER_EVENTS))
      .max(BROWSER_EVENTS.length)
      .transform((values) => [...new Set(values)]),
    intakeEnabled: z.boolean().optional().default(false),
    landingVersion: z.string().trim().max(50).optional().default(""),
    sourceId: id.nullable().optional(),
    products: z.array(mapping).max(50).optional().default([]),
    telegramDestinationIds: z.array(z.string().max(40)).max(10).optional().default([]),
    shopifyEnabled: z.boolean().optional().default(false),
  })
  .refine(
    (data) => !data.enabled || (data.profileId && data.events.length),
    "Choose a tracking profile and at least one event to enable tracking.",
  );

const MANAGED_EXTERNALLY = "This page is managed in Marketing → Landing pages. Edit it there.";

export const metaRoutes = Router({ mergeParams: true });
// meta.manage keeps full control; narrower permissions cover one area each.
const AREA = {
  view: [P.meta.view, P.meta.manage, P.meta.rules, P.meta.events, P.landingPages.manage],
  profiles: [P.meta.manage],
  pages: [P.landingPages.manage, P.meta.manage],
  rules: [P.meta.rules, P.meta.manage],
  events: [P.meta.events, P.meta.manage],
};
const allow = (req, area) =>
  assert(AREA[area].some((p) => can(req.user, p)), "Permission denied", 403);
metaRoutes.use((req, res, next) => {
  allow(req, "view");
  requireBusinesses(req.user, [req.params.business]);
  // One Meta workspace per brand: the legacy brands keep their historical
  // document keys, other organizations' brands are keyed per organization.
  req.workspaceId = scopedKey(req.params.business);
  res.set("Cache-Control", "no-store");
  next();
});

function view(doc, extra = {}) {
  return {
    profiles: doc?.profiles || [],
    pages: (doc?.pages || []).map((p) => {
      const page = p.toObject?.() || p;
      return { ...page, rules: page.rules?.length ? page.rules : DEFAULT_CONVERSION_RULES };
    }),
    revision: doc?.__v ?? -1,
    hasCredential: !!doc?.hasCredential,
    ...extra,
  };
}
// Separate health per channel: a working Conversions API must never look
// broken because the Marketing API (ROAS, discovery) is not authorized.
async function diagnostics(doc) {
  const profiles = doc?.profiles || [];
  if (!profiles.length) return {};
  const [accepted, failed] = await Promise.all(["ACCEPTED", "FAILED"].map((state) =>
    MetaEvent.aggregate([
      { $match: { business: workspaceBrand(doc), state } },
      { $sort: { updatedAt: -1 } },
      { $group: { _id: "$profileId", at: { $first: "$updatedAt" }, error: { $first: "$lastError" }, count: { $sum: 1 } } },
    ])));
  const by = (rows) => Object.fromEntries(rows.map((r) => [String(r._id), r]));
  const ok = by(accepted), ko = by(failed);
  const checks = doc.marketingHealth?.checks || [];
  const check = (key) => checks.find((c) => c.key === key);
  const result = {};
  for (const p of profiles) {
    const id = String(p._id);
    const pages = (doc.pages || []).filter((pg) => String(pg.profileId) === id);
    const health = p.health || {};
    const capi = !p.serverEnabled ? { status: "OFF", detail: "Server events are disabled." }
      : !p.hasCapiToken ? { status: "ERROR", detail: "No Conversions API token." }
      : health.status === "OK" ? { status: "OK", detail: health.method === "TEST_EVENT" ? "Test event accepted by Meta." : "Last event accepted by Meta." }
      : health.status === "ERROR" ? { status: "ERROR", detail: health.error, code: health.code, fbtraceId: health.fbtraceId }
      : { status: "UNVERIFIED", detail: "No event delivered yet. Send a test event to verify." };
    const account = p.accountId && check(`account:${p.accountId}`);
    const insights = p.accountId && check(`insights:${p.accountId}`);
    result[id] = {
      dataset: /^\d+$/.test(p.pixelId || "") && !p.disabled ? { status: "OK", detail: `Dataset ${p.pixelId}` } : { status: "OFF", detail: p.disabled ? "Profile disabled." : "No dataset ID." },
      browser: !p.browserEnabled || p.disabled ? { status: "OFF", detail: "Browser Pixel disabled for this profile." }
        : pages.some((pg) => pg.enabled) ? { status: "OK", detail: `Active on ${pages.filter((pg) => pg.enabled).map((pg) => pg.name).join(", ")}` }
        : { status: "IDLE", detail: "Not active on any landing page." },
      capi: { ...capi, checkedAt: health.checkedAt, lastAcceptedAt: ok[id]?.at, accepted: ok[id]?.count || 0, failed: ko[id]?.count || 0, lastFailure: ko[id]?.error },
      marketing: !doc.hasCredential ? { status: "NOT_CONNECTED", detail: "No Marketing API token saved. Discovery and ROAS are unavailable; conversion tracking is not affected." }
        : !p.accountId ? { status: "OFF", detail: "No ad account on this profile." }
        : account ? { status: account.status, detail: account.error ? `${account.error}${account.hint ? `. ${account.hint}` : ""}` : "Ad account readable.", checkedAt: doc.marketingHealth.checkedAt }
        : { status: "UNVERIFIED", detail: "Run the Marketing API check." },
      insights: !doc.hasCredential || !p.accountId ? { status: "UNAVAILABLE", detail: "Needs a Marketing API token with ads_read on the ad account." }
        : insights ? { status: insights.status, detail: insights.error || "Spend is readable for ROAS." }
        : { status: "UNVERIFIED", detail: "Run the Marketing API check." },
    };
  }
  return result;
}

metaRoutes.get("/", async (req, res) => {
  const [doc, telegram, sources, products] = await Promise.all([
    MetaWorkspace.findById(req.workspaceId),
    TelegramSetting.findById("telegram").select("destinations._id destinations.name destinations.enabled").lean(),
    OrderSource.find({ active: true }).select("name isDefault").sort({ sortOrder: 1, name: 1 }).lean(),
    catalogModelFor(req.params.business).find({ active: true, ...catalogFilter(req.params.business) }).select("name price").sort({ sortOrder: 1, name: 1 }).lean(),
  ]);
  res.json(view(doc, {
    options: {
      telegramDestinations: (telegram?.destinations || []).map((d) => ({ _id: String(d._id), name: d.name, enabled: d.enabled !== false })),
      sources,
      products,
      shopifyConfigured: shopifyConfigured(),
      milestones: CONVERSION_MILESTONES,
      builtin: Object.fromEntries(Object.values(BUILTIN_PAGES).filter((d) => d.business === req.params.business)
        .map((d) => [d.key, { url: publishedUrl(d), productKeys: d.productKeys }])),
    },
    diagnostics: await diagnostics(doc),
    marketingHealth: doc?.marketingHealth || null,
    can: {
      profiles: AREA.profiles.some((p) => can(req.user, p)),
      pages: AREA.pages.some((p) => can(req.user, p)),
      rules: AREA.rules.some((p) => can(req.user, p)),
      events: AREA.events.some((p) => can(req.user, p)),
    },
  }));
});

async function editable(req) {
  const doc =
    (await MetaWorkspace.findById(req.workspaceId)) ||
    new MetaWorkspace({ _id: req.workspaceId, brandCode: req.params.business });
  assert(
    revision.parse(req.body.revision) === (doc.__v ?? -1),
    "Settings changed. Reload and try again.",
    409,
  );
  return doc;
}
async function save(req, res, doc, action, target) {
  await mongoose.connection.transaction(async (session) => {
    await doc.save({ session });
    await audit(
      req.actor,
      action,
      "MetaWorkspace",
      target || doc._id,
      doc._id,
      {},
      session,
    );
  });
  res.json(view(doc));
}
for (const [collection, schema] of [
  ["profiles", profile],
  ["pages", page],
]) {
  metaRoutes.put("/" + collection + "/:itemId", async (req, res) => {
    allow(req, collection);
    const doc = await editable(req);
    const data = schema.parse(req.body);
    const itemId = req.params.itemId;
    const item = itemId === "new" ? null : doc[collection].id(id.parse(itemId));
    assert(itemId === "new" || item, "Record not found.", 404);
    if (collection === "pages") {
      assert(item?.managedBy !== "EXTERNAL", MANAGED_EXTERNALLY, 409);
      // Built-in and studio pages keep their stable key and published address.
      if (item?.builtinKey || item?.managedBy === "STUDIO") data.url = item.url;
      // This screen assigns the brand's own profiles only (shared datasets are
      // chosen in Landing Pages → Integrations).
      data.profileWorkspaceId = undefined;
      assert(
        !data.profileId || doc.profiles.id(data.profileId),
        "Choose a profile belonging to this business.",
      );
      assert(
        !doc.pages.some((p) => p.url === data.url && p.id !== itemId),
        "This landing page is already registered.",
        409,
      );
      assert(new Set(data.products.map((m) => m.key)).size === data.products.length,
        "Each product key can be mapped once.");
      for (const m of data.products)
        assert(await catalogModelFor(req.params.business).exists({ _id: m.catalogItemId, ...catalogFilter(req.params.business) }),
          "Map each product to an ERP catalog item of this business.");
      assert(!data.sourceId || await OrderSource.exists({ _id: data.sourceId }), "Choose an order source.");
      assert(!data.intakeEnabled || data.products.length, "Map at least one product before enabling order intake.");
    }
    if (item) item.set(data);
    else doc[collection].push(collection === "pages" ? { ...data, rules: DEFAULT_CONVERSION_RULES } : data);
    await save(
      req,
      res,
      doc,
      collection === "pages" ? "META_PAGE_SAVED" : "META_PROFILE_SAVED",
      item?.id || doc[collection].at(-1).id,
    );
    // Listed in Marketing → Landing pages as an external page.
    if (collection === "pages") await adoptIntegrationRecord(doc.toObject(), (item || doc.pages.at(-1)).toObject());
  });
  metaRoutes.delete("/" + collection + "/:itemId", async (req, res) => {
    allow(req, collection);
    const doc = await editable(req);
    const item = doc[collection].id(id.parse(req.params.itemId));
    assert(item, "Record not found.", 404);
    assert(!item.builtinKey, "Built-in landing pages cannot be removed. Turn off intake and tracking instead.", 409);
    if (collection === "pages") {
      assert(!item.managedBy, MANAGED_EXTERNALLY.replace("Edit it", "Archive it"), 409);
      await MetaSecret.deleteOne({ _id: String(item._id) });
      await removeAdopted(item._id, req.actor);
    }
    if (collection === "profiles")
      assert(
        !doc.pages.some((p) => p.profileId?.equals(item._id)),
        "Reassign or unlink the pages using this profile first.",
        409,
      );
    if (collection === "profiles") await MetaSecret.deleteOne({ _id: String(item._id) });
    item.deleteOne();
    await save(
      req,
      res,
      doc,
      collection === "pages" ? "META_PAGE_REMOVED" : "META_PROFILE_REMOVED",
      req.params.itemId,
    );
  });
}

metaRoutes.put("/connection", async (req, res) => {
  allow(req, "profiles");
  const doc = await editable(req);
  const token = z
    .string()
    .trim()
    .min(1)
    .max(8192)
    .nullable()
    .parse(req.body.token);
  if (token) {
    await metaRequest(token, "me/adaccounts");
    doc.credential = encryptCredentials({ token });
  } else {
    doc.credential = undefined;
    // The encrypted field is excluded from the normal query.
    doc.markModified("credential");
  }
  doc.hasCredential = Boolean(token);
  await save(req, res, doc, token ? "META_TOKEN_SAVED" : "META_TOKEN_REMOVED");
});
async function tokenFor(business) {
  const connection =
    await MetaWorkspace.findById(business).select("+credential");
  assert(connection?.credential, "Connect a Meta access token first.", 409);
  return decryptCredentials(connection.credential).token;
}
metaRoutes.get("/accounts", async (req, res) => {
  allow(req, "profiles");
  res.json(
    await metaRequest(await tokenFor(req.workspaceId), "me/adaccounts", {
      after: z.string().max(4096).optional().parse(req.query.after),
    }),
  );
});
metaRoutes
  .route("/accounts/:accountId/pixels")
  .get(async (req, res) => {
    allow(req, "profiles");
    const edge = "act_" + accountId.parse(req.params.accountId) + "/adspixels";
    res.json(
      await metaRequest(await tokenFor(req.workspaceId), edge, {
        after: z.string().max(4096).optional().parse(req.query.after),
      }),
    );
  })
  .post(async (req, res) => {
    allow(req, "profiles");
    const account = accountId.parse(req.params.accountId);
    const pixel = await metaRequest(
      await tokenFor(req.workspaceId),
      "act_" + account + "/adspixels",
      { name: name.parse(req.body.name) },
    );
    await audit(
      req.actor,
      "META_PIXEL_CREATED",
      "MetaPixel",
      pixel.id,
      req.params.business,
      { accountId: account },
    );
    res.status(201).json(pixel);
  });

// ---- Data sources: Conversions API token, connection test, test events ----
const findProfile = (doc, profileId) => {
  const item = doc.profiles.id(id.parse(profileId));
  assert(item, "Profile not found.", 404);
  return item;
};
metaRoutes.put("/profiles/:profileId/token", async (req, res) => {
  allow(req, "profiles");
  const doc = await editable(req);
  const item = findProfile(doc, req.params.profileId);
  const token = z.string().trim().min(20).max(8192).nullable().parse(req.body.token);
  if (token) {
    await MetaSecret.updateOne(
      { _id: String(item._id) },
      { $set: { kind: "CAPI_TOKEN", business: workspaceBrand(doc), encrypted: encryptCredentials({ token }) } },
      { upsert: true },
    );
  } else await MetaSecret.deleteOne({ _id: String(item._id) });
  item.hasCapiToken = Boolean(token);
  item.tokenUpdatedAt = new Date();
  item.health = { status: "UNKNOWN" };
  await save(req, res, doc, token ? "META_CAPI_TOKEN_SAVED" : "META_CAPI_TOKEN_REMOVED", item.id);
});
// Conversions API check. A CAPI token (Events Manager) is authorized to
// POST events to its dataset only: it cannot read the dataset node, so the
// check never uses a Graph GET. With a Test Event Code it sends one synthetic
// ERPConnectionTest custom event; otherwise it reports the last real delivery.
async function sendTestEvent(item, token) {
  const now = Math.floor(Date.now() / 1000);
  return postEvents({
    datasetId: item.pixelId,
    token,
    graphVersion: item.graphVersion,
    testEventCode: item.testEventCode,
    data: [{
      event_name: "ERPConnectionTest",
      event_time: now,
      event_id: `logix-erp-test:${item.id}:${now}`,
      action_source: "system_generated",
      user_data: { external_id: ["logix-erp-connection-test"] },
    }],
  });
}
const testHealth = (result) => result.ok && result.eventsReceived === 1
  ? { status: "OK", error: "", method: "TEST_EVENT", fbtraceId: result.fbtraceId }
  : { status: "ERROR", error: result.error || "Meta did not report the event as received.", code: result.code, subcode: result.subcode, fbtraceId: result.fbtraceId, method: "TEST_EVENT" };

metaRoutes.post("/profiles/:profileId/test", async (req, res) => {
  allow(req, "profiles");
  const doc = await MetaWorkspace.findById(req.workspaceId);
  assert(doc, "Profile not found.", 404);
  const item = findProfile(doc, req.params.profileId);
  const token = await profileToken(item._id);
  assert(token, "Save a Conversions API token first.", 409);
  let health;
  if (item.testEventCode) health = await recordCapiHealth(item._id, testHealth(await sendTestEvent(item, token)));
  else {
    const last = await MetaEvent.findOne({ profileId: item._id, state: { $in: ["ACCEPTED", "FAILED"] } }).sort({ updatedAt: -1 }).lean();
    health = await recordCapiHealth(item._id, last?.state === "ACCEPTED"
      ? { status: "OK", error: "", method: "DELIVERY" }
      : last ? { status: "ERROR", error: last.lastError || "Last event failed.", method: "DELIVERY" }
      : { status: "UNVERIFIED", error: "Add a Meta Test Event Code to verify delivery, or wait for the first confirmed order.", method: "DELIVERY" });
  }
  await audit(req.actor, "META_PROFILE_TESTED", "MetaWorkspace", item.id, doc._id, { status: health.status });
  res.json({ ...health, testEventCode: item.testEventCode || null });
});
// Sends one synthetic custom event with the profile's Test Event Code. Never
// a Purchase, never an order's data. Meta keeps test events in the dataset.
metaRoutes.post("/profiles/:profileId/test-event", async (req, res) => {
  allow(req, "events");
  const doc = await MetaWorkspace.findById(req.workspaceId);
  assert(doc, "Profile not found.", 404);
  const item = findProfile(doc, req.params.profileId);
  assert(item.testEventCode, "Add a Meta Test Event Code to this profile first.", 409);
  const token = await profileToken(item._id);
  assert(token, "Save a Conversions API token first.", 409);
  const result = await sendTestEvent(item, token);
  await recordCapiHealth(item._id, testHealth(result));
  await audit(req.actor, "META_TEST_EVENT_SENT", "MetaWorkspace", item.id, doc._id, { ok: result.ok });
  res.json({
    transmitted: true,
    accepted: result.ok && result.eventsReceived === 1,
    eventsReceived: result.eventsReceived ?? null,
    fbtraceId: result.fbtraceId || null,
    error: result.ok ? null : result.error,
    code: result.code ?? null,
    testEventCode: item.testEventCode,
  });
});

// Marketing API check with the Marketing token (never a CAPI token):
// ad-account list, each profile's ad account, its insights and dataset.
metaRoutes.post("/connection/test", async (req, res) => {
  allow(req, "profiles");
  const doc = await MetaWorkspace.findById(req.workspaceId);
  const token = await tokenFor(req.workspaceId);
  const run = async (key, label, path) => {
    const r = await graphGet(token, path);
    return r.ok
      ? { key, label, status: "OK" }
      : { key, label, status: "ERROR", error: r.error.message, hint: permissionHint(r.error), code: r.error.code, subcode: r.error.subcode, fbtraceId: r.error.fbtraceId };
  };
  const checks = [await run("adaccounts", "Ad account list (me/adaccounts)", "me/adaccounts?fields=id&limit=1")];
  for (const accountId of [...new Set(doc.profiles.map((p) => p.accountId).filter(Boolean))]) {
    checks.push(await run(`account:${accountId}`, `Ad account act_${accountId}`, `act_${accountId}?fields=id,account_status`));
    checks.push(await run(`insights:${accountId}`, `Insights act_${accountId} (ads_read)`, `act_${accountId}/insights?fields=spend&date_preset=yesterday`));
  }
  for (const pixelId of [...new Set(doc.profiles.map((p) => p.pixelId).filter(Boolean))])
    checks.push(await run(`dataset:${pixelId}`, `Dataset ${pixelId} metadata`, `${pixelId}?fields=id,name`));
  const marketingHealth = { checkedAt: new Date(), checks };
  await MetaWorkspace.updateOne({ _id: doc._id }, { $set: { marketingHealth } });
  await audit(req.actor, "META_MARKETING_TESTED", "MetaWorkspace", doc._id, doc._id, { ok: checks.every((c) => c.status === "OK") });
  res.json(marketingHealth);
});

// ---- Landing pages: intake secret ----
metaRoutes.post("/pages/:pageId/secret", async (req, res) => {
  allow(req, "pages");
  const doc = await editable(req);
  const page = doc.pages.id(id.parse(req.params.pageId));
  assert(page, "Landing page not found.", 404);
  const secret = await issueIntakeSecret(doc._id, page._id);
  page.hasIntakeSecret = true;
  page.secretRotatedAt = new Date();
  await mongoose.connection.transaction(async (session) => {
    await doc.save({ session });
    await audit(req.actor, "LANDING_PAGE_SECRET_ROTATED", "MetaWorkspace", page.id, doc._id, {}, session);
  });
  // Shown once. Only the encrypted value is stored.
  res.json({ ...view(doc), issued: { pageId: page.id, secret } });
});

// ---- Conversion rules ----
metaRoutes.put("/pages/:pageId/rules", async (req, res) => {
  allow(req, "rules");
  const doc = await editable(req);
  const page = doc.pages.id(id.parse(req.params.pageId));
  assert(page, "Landing page not found.", 404);
  assert(page.managedBy !== "EXTERNAL", MANAGED_EXTERNALLY, 409);
  const data = rules.parse(req.body.rules);
  const problem = validateConversionRules(data);
  assert(!problem, problem);
  page.rules = data;
  await save(req, res, doc, "META_RULES_SAVED", page.id);
});

// ---- Event monitor ----
metaRoutes.get("/events", async (req, res) => {
  const filter = { business: req.params.business };
  const q = req.query;
  if (q.state) filter.state = z.enum(["PENDING", "PROCESSING", "ACCEPTED", "FAILED", "SUPPRESSED"]).parse(q.state);
  if (q.eventName) filter.eventName = z.string().max(50).parse(q.eventName);
  if (q.landingPageId) filter.landingPageId = id.parse(q.landingPageId);
  if (q.datasetId) filter.datasetId = assetId.parse(q.datasetId);
  if (q.order) filter.orderNumber = { $regex: escapeRegex(z.string().max(40).parse(q.order)), $options: "i" };
  const p = pagination(q);
  const [items, total, counts] = await Promise.all([
    MetaEvent.find(filter).select("-payload.user_data -lockToken").sort({ createdAt: -1 }).skip(p.skip).limit(p.limit).lean(),
    MetaEvent.countDocuments(filter),
    MetaEvent.aggregate([{ $match: { business: req.params.business } }, { $group: { _id: "$state", count: { $sum: 1 } } }]),
  ]);
  res.json({ items, total, page: p.page, limit: p.limit, counts: Object.fromEntries(counts.map((c) => [c._id, c.count])) });
});
metaRoutes.post("/events/:eventId/retry", async (req, res) => {
  allow(req, "events");
  const event = await MetaEvent.findOne({ _id: id.parse(req.params.eventId), business: req.params.business }).select("_id state").lean();
  assert(event, "Event not found.", 404);
  const retried = await retryEvent(event._id);
  assert(retried, "Only failed events can be retried.", 409);
  await audit(req.actor, "META_EVENT_RETRIED", "MetaEvent", event._id, req.params.business, {});
  res.json({ state: retried.state });
});

export async function publicMetaConfig(req, res) {
  res.set("Cache-Control", "no-store");
  const pageId = id.parse(req.params.id);
  const doc = await MetaWorkspace.findOne({ "pages._id": pageId });
  const landing = doc?.pages.id(pageId);
  const profile = landing?.enabled && doc.profiles.id(landing.profileId);
  const assigned = profile && !profile.disabled && profile.browserEnabled !== false ? profile : null;
  res.json(
    assigned
      ? { pixelId: assigned.pixelId, url: landing.url, events: landing.events }
      : { pixelId: null },
  );
}
