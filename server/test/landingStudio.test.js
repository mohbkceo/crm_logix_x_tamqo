// Landing page studio: multi-brand pages, per-brand OpenAI keys, section
// inputs and exclusions, durable generation, versions and publication,
// authorized Meta assets, ad-set associations, attribution, checkout and
// isolation. OpenAI and Meta are never called: their HTTP endpoints are
// replaced by local fakes, and no real credential is used.
import { before, after, beforeEach, test, mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import sharp from "sharp";
import supertest from "supertest";
import { MongoMemoryReplSet } from "mongodb-memory-server";

process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY = "ab".repeat(32);
process.env.LANDING_PUBLIC_ORIGIN = "https://shop.example.test";
process.env.LANDING_ASSET_DIR = mkdtempSync(path.join(tmpdir(), "landing-assets-"));
process.env.LANDING_DEPENDENCY_DELAY_MS = "0";
for (const k of ["CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET", "SHOPIFY_STORE_DOMAIN"]) delete process.env[k];

const { app } = await import("../src/app.js");
const { seed } = await import("../src/seed.js");
const { migrate } = await import("../src/migrate.js");
const { User } = await import("../src/models/security.js");
const { Order, LogixProduct, TamqoPlan, OrderSource, Wilaya } = await import("../src/models/index.js");
const { DeliveryAgency, DeliveryRate } = await import("../src/models/delivery.js");
const { MetaEvent, MetaWorkspace } = await import("../src/models/meta.js");
const { TelegramSetting } = await import("../src/models/telegram.js");
const { PlatformSetting } = await import("../src/platform/models.js");
const { withOrganization, runUnscoped } = await import("../src/core/tenancy/context.js");
const { LEGACY_ORGANIZATION_ID } = await import("../src/core/tenancy/legacy.js");
const { encryptCredentials } = await import("../src/services/delivery/credentials.js");
const { LandingGeneration, LandingAdAssociation, LandingPage, MetaConnection } = await import("../src/modules/landing/models.js");
const { providers, runGenerationBatch, sweepInterrupted } = await import("../src/modules/landing/generation.js");
const { OpenAIError } = await import("../src/modules/ai/openai.js");
const { BrandAiConfig } = await import("../src/modules/ai/models.js");

const LOGIX_KEY = "sk-logix-" + "a".repeat(40);
const TAMQO_KEY = "sk-tamqo-" + "b".repeat(40);
const ATLAS_KEY = "sk-atlas-" + "c".repeat(40);
const password = "studio-test-password";
let replica, admin, plaque, stand, plan, commune16, shopOwner;
const calls = []; // every (fake) OpenAI image request

const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.body).slice(0, 600));
  return res.body;
};
async function login(email) {
  const agent = supertest.agent(app);
  ok(await agent.post("/api/auth/login").send({ email, password }));
  return agent;
}
const image = (w, h, color = "#3355aa") =>
  sharp({ create: { width: w, height: h, channels: 3, background: color } }).webp().toBuffer();

// Fake OpenAI endpoints: models (connection test) and image requests.
function fakeOpenAI(t, { fail } = {}) {
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const u = new URL(String(url));
    if (u.hostname === "api.openai.com" && u.pathname === "/v1/models") {
      const key = options.headers.Authorization.replace("Bearer ", "");
      if (!key.startsWith("sk-")) return Response.json({ error: { message: "bad" } }, { status: 401 });
      return Response.json({ data: [{ id: "gpt-image-1" }, { id: "gpt-4o" }, { id: "gpt-image-2.6-sunburst" }, { id: "gpt-image-1-mini" }] });
    }
    if (u.hostname === "127.0.0.1" || u.hostname === "localhost") return realFetch(url, options);
    throw new Error(`Unexpected network call to ${u.hostname}`);
  });
  const fake = (mode) => async (key, request) => {
    calls.push({ mode, key, ...request, images: request.images?.length || 0, imageSizes: (request.images || []).map((i) => i.buffer.length) });
    if (fail) throw fail;
    const [w, h] = request.size.split("x").map(Number);
    return { buffer: await image(w, h), requestId: "req_test", usage: { inputTokens: 1000, outputTokens: 1584, textTokens: 900, imageTokens: 100, totalTokens: 2584 } };
  };
  providers.generateImage = fake("generate");
  providers.editImage = fake("edit");
}
async function drain() {
  for (let i = 0; i < 50; i++) if (!(await runGenerationBatch({ limit: 20 }))) return;
}

before(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  await mongoose.connect(replica.getUri("studio_tests"));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  await seed();
  [plaque, stand] = await LogixProduct.create([{ name: "Plaque NFC", price: 2900 }, { name: "Stand NFC", price: 3500 }]);
  [plan] = await TamqoPlan.create([{ name: "Sizan 3 mois", price: 4000, durationDays: 90 }]);
  await OrderSource.create({ name: "Landing page", isDefault: true });
  const agency = await DeliveryAgency.create({ name: "ABEX", code: "ABEX", businesses: ["LOGIX", "TAMQO"], integrationType: "MANUAL", apiProvider: "MANUAL" });
  await DeliveryRate.create({ agencyId: agency._id, wilayaId: (await Wilaya.findOne({ agencyId: "16" }))._id, homePrice: 600, deskPrice: 400 });
  await TelegramSetting.create({ _id: "telegram", enabled: true, destinations: [{ name: "Orders", chatId: "-100", businessTypes: ["LOGIX_ONLY"] }] });
  await User.create({ name: "Owner", email: "owner@studio.test", passwordHash: await bcrypt.hash(password, 4), role: "SUPER_ADMIN", businessAccess: ["LOGIX", "TAMQO"], permissions: [] });
  await migrate();
  admin = await login("owner@studio.test");
  commune16 = (await import("../../landing-pages/nfc-plaques/config/regions-58.json", { with: { type: "json" } })).default.find(([c]) => c === "16")[2][0][0];
}, { timeout: 300000 });
after(async () => {
  mock.restoreAll();
  await mongoose.disconnect();
  await replica?.stop();
});
beforeEach(() => {
  calls.length = 0;
});

let logixA, logixB, tamqoPage;

test("AI configuration is per brand, verified before saving, and never returned", async (t) => {
  fakeOpenAI(t);
  const bad = await admin.put("/api/ai-config/LOGIX").send({ revision: -1, apiKey: "not-a-key" });
  assert.equal(bad.status, 400);
  const saved = ok(await admin.put("/api/ai-config/LOGIX").send({ revision: -1, apiKey: LOGIX_KEY, model: "gpt-image-1", quality: "medium" }));
  assert.equal(saved.configured, true);
  assert.equal(saved.keyHint, "…aaaa");
  assert.deepEqual(saved.health.models, ["gpt-image-1", "gpt-image-1-mini", "gpt-image-2.6-sunburst"]);
  const list = ok(await admin.get("/api/ai-config"));
  const text = JSON.stringify(list);
  assert.ok(!text.includes(LOGIX_KEY) && !text.includes("credential"));
  assert.equal(list.brands.find((b) => b.brandCode === "TAMQO").configured, false);
  const stored = await withOrganization(LEGACY_ORGANIZATION_ID, () => BrandAiConfig.findOne({ brandCode: "LOGIX" }).select("+credential").lean());
  assert.ok(stored.credential && !stored.credential.includes("sk-"));
});

test("multiple pages per brand and pages of another brand inherit brand and product inputs", async () => {
  logixA = ok(await admin.post("/api/landing-pages").send({ brandCode: "LOGIX", name: "NFC Stands for cafés", productIds: [String(stand._id), String(plaque._id)] }), 201);
  logixB = ok(await admin.post("/api/landing-pages").send({ brandCode: "LOGIX", name: "NFC Stands for retailers", productIds: [String(stand._id)] }), 201);
  tamqoPage = ok(await admin.post("/api/landing-pages").send({ brandCode: "TAMQO", name: "Sizan for agencies", productIds: [String(plan._id)], language: "fr", objective: "LEAD" }), 201);
  assert.equal(logixA.slug, "nfc-stands-for-cafes");
  const conflict = await admin.post("/api/landing-pages").send({ brandCode: "LOGIX", name: "Another page", slug: "nfc-stands-for-cafes" });
  assert.equal(conflict.status, 409);
  const reserved = await admin.post("/api/landing-pages").send({ brandCode: "LOGIX", name: "Another page", slug: "nfc-plaques" });
  assert.equal(reserved.status, 409);
  const page = ok(await admin.get(`/api/landing-pages/${logixA._id}`)).page;
  assert.deepEqual(page.inputs.map((i) => i.label), ["Brand name", "Stand NFC", "Plaque NFC", "Prices (from the ERP)"]);
  assert.equal(page.sections.length, 7);
  // Prices go to the offer sections only by default.
  const pricing = page.inputs.find((i) => i.category === "PRICING");
  const excluding = page.sections.filter((s) => s.excludedInputIds.includes(pricing._id)).map((s) => s.key);
  assert.deepEqual(excluding, ["hero", "problem", "transformation", "benefits", "how-it-works"]);
  // The built-in page is part of the list, unchanged.
  const list = ok(await admin.get("/api/landing-pages"));
  const builtin = list.items.find((p) => p.kind === "BUILTIN");
  assert.equal(builtin.slug, "nfc-plaques");
  assert.equal(builtin.url, "https://shop.example.test/lp/nfc-plaques/");
  assert.equal(list.items.filter((p) => p.brandCode === "LOGIX").length, 3);
});

test("a brand without its own OpenAI key cannot generate, even when another brand has one", async (t) => {
  fakeOpenAI(t);
  const res = await admin.post(`/api/landing-pages/${tamqoPage._id}/generate`).send({ sections: ["hero"] });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "AI_NOT_CONFIGURED");
  assert.equal(await withOrganization(LEGACY_ORGANIZATION_ID, () => LandingGeneration.countDocuments({ landingPageId: tamqoPage._id })), 0);
  assert.equal(calls.length, 0);
  ok(await admin.put("/api/ai-config/TAMQO").send({ revision: -1, apiKey: TAMQO_KEY }));
});

let logo;
test("all seven sections generate desktop and mobile compositions with the brand's own key", async (t) => {
  fakeOpenAI(t);
  // A shared logo input, and a product photo only for the offer section.
  const logoRes = ok(await admin.post(`/api/landing-pages/${logixA._id}/inputs/image`).field("label", "Logix logo").field("category", "LOGO")
    .attach("image", await image(300, 120, "#ff0055"), { filename: "logo.png", contentType: "image/webp" }), 201);
  logo = logoRes.page.inputs.find((i) => i.label === "Logix logo");
  assert.ok(logo.asset.url.startsWith("/api/landing-pages/assets/"));
  ok(await admin.post(`/api/landing-pages/${logixA._id}/sections/offer/inputs/image`).field("label", "Stand photo").field("category", "PRODUCT_PHOTO")
    .attach("image", await image(400, 600, "#00aa55"), { filename: "stand.webp", contentType: "image/webp" }), 201);
  // Exclude the logo from Problem.
  ok(await admin.post(`/api/landing-pages/${logixA._id}/sections/problem/exclusions`).send({ inputId: logo._id, excluded: true }));

  const estimate = ok(await admin.post(`/api/landing-pages/${logixA._id}/generate/estimate`).send({}));
  assert.equal(estimate.images, 14);
  assert.ok(estimate.estimateUsd > 0);
  const queued = ok(await admin.post(`/api/landing-pages/${logixA._id}/generate`).send({ confirmEstimateUsd: estimate.estimateUsd }), 202);
  assert.equal(queued.jobs, 14);
  // Durable: the jobs exist without the editor; the worker processes them.
  await drain();
  const jobs = await withOrganization(LEGACY_ORGANIZATION_ID, () => LandingGeneration.find({ landingPageId: logixA._id }).lean());
  assert.equal(jobs.length, 14);
  assert.ok(jobs.every((j) => j.status === "COMPLETED" && j.assetId), JSON.stringify(jobs.map((j) => [j.sectionKey, j.device, j.status, j.error])));
  assert.equal(calls.length, 14);
  assert.ok(calls.every((c) => c.key === LOGIX_KEY));
  // Dedicated compositions per device, not resized copies.
  assert.deepEqual([...new Set(calls.filter((c) => c.size === "1536x1024").map(() => "D"))], ["D"]);
  assert.equal(calls.filter((c) => c.size === "1536x1024").length, 7);
  assert.equal(calls.filter((c) => c.size === "1024x1536").length, 7);
  // Problem: no logo bytes, no logo in the manifest, no prices in the prompt;
  // the batch Hero (generated with the logo) is not used as reference.
  const problem = jobs.find((j) => j.sectionKey === "problem" && j.device === "MOBILE");
  assert.ok(!problem.manifest.imageInputs.some((i) => i.id === logo._id));
  assert.equal(problem.manifest.heroReference, null);
  assert.match(problem.manifest.heroReferenceNote, /Logix logo/);
  assert.ok(!problem.prompt.includes("Prices (exactly as sold"));
  // Benefits includes the logo: the batch Hero is its style reference.
  const benefits = jobs.find((j) => j.sectionKey === "benefits" && j.device === "MOBILE");
  const hero = jobs.find((j) => j.sectionKey === "hero" && j.device === "MOBILE");
  assert.equal(benefits.manifest.heroReference.generationId, String(hero._id));
  // Offer includes prices from the ERP and its local product photo.
  const offer = jobs.find((j) => j.sectionKey === "offer" && j.device === "DESKTOP");
  assert.match(offer.prompt, /Stand NFC: 3\D?500 DA/);
  assert.deepEqual(offer.manifest.priceSnapshot.map((p) => p.price).sort(), [2900, 3500]);
  assert.ok(offer.manifest.imageInputs.some((i) => i.label === "Stand photo"));
  assert.ok(offer.cost.recordedUsd > 0 && offer.cost.estimatedUsd > 0);
});

test("excluded inputs never reach a section, and restoring brings them back", async () => {
  const preview = ok(await admin.get(`/api/landing-pages/${logixA._id}/sections/problem/request?device=MOBILE`));
  assert.ok(!preview.manifest.imageInputs.some((i) => i.label === "Logix logo"));
  ok(await admin.post(`/api/landing-pages/${logixA._id}/sections/problem/exclusions`).send({ inputId: logo._id, excluded: false }));
  const restored = ok(await admin.get(`/api/landing-pages/${logixA._id}/sections/problem/request?device=MOBILE`));
  assert.ok(restored.manifest.imageInputs.some((i) => i.label === "Logix logo"));
  // The shared library still holds the logo for every section.
  const page = ok(await admin.get(`/api/landing-pages/${logixA._id}`)).page;
  assert.ok(page.inputs.some((i) => i._id === logo._id));
  ok(await admin.post(`/api/landing-pages/${logixA._id}/sections/problem/exclusions`).send({ inputId: logo._id, excluded: true }));
});

async function approveAll(pageId) {
  const editor = ok(await admin.get(`/api/landing-pages/${pageId}`));
  for (const [, devices] of Object.entries(editor.generations.sections))
    for (const device of ["DESKTOP", "MOBILE"]) {
      const latest = devices[device].latest;
      if (latest?.status === "COMPLETED" && devices[device].approved?._id !== latest._id)
        ok(await admin.post(`/api/landing-pages/${pageId}/generations/${latest._id}/approve`));
    }
  return ok(await admin.get(`/api/landing-pages/${pageId}`));
}

let v1HeroUrl;
test("publishing needs approved compositions; the live page stays on its version while the draft changes", async (t) => {
  fakeOpenAI(t);
  const early = await admin.post(`/api/landing-pages/${logixA._id}/publish`);
  assert.equal(early.status, 422);
  assert.ok(early.body.validation.errors.some((e) => e.code === "SECTION_NOT_APPROVED"));
  const editor = await approveAll(logixA._id);
  assert.equal(editor.validation.ready, true, JSON.stringify(editor.validation));
  const published = ok(await admin.post(`/api/landing-pages/${logixA._id}/publish`));
  assert.equal(published.page.status, "PUBLISHED");
  assert.equal(published.page.publishedVersionNumber, 1);
  const html = (await supertest(app).get(`/lp/${logixA.slug}/`).expect(200)).text;
  v1HeroUrl = editor.generations.sections.hero.MOBILE.approved.asset.url;
  assert.ok(html.includes(v1HeroUrl));
  assert.ok(html.includes('media="(min-width: 900px)"'));
  assert.ok(!/sk-|credential|prompt/i.test(html));
  const record = (await MetaWorkspace.findOne({ "pages._id": logixA._id }).lean()).pages.find((p) => String(p._id) === logixA._id);
  assert.equal(record.intakeEnabled, true);
  assert.equal(record.landingVersion, "v1");
  assert.equal(record.products.length, 2);

  // Regenerate only the Benefits mobile composition: nothing else changes,
  // and the live page keeps version 1 until the next publication.
  const before = editor.generations.sections;
  ok(await admin.post(`/api/landing-pages/${logixA._id}/generate`).send({ sections: ["benefits"], devices: ["MOBILE"] }), 202);
  await drain();
  assert.equal(calls.length, 1);
  const after = ok(await admin.get(`/api/landing-pages/${logixA._id}`)).generations.sections;
  for (const key of Object.keys(before))
    for (const device of ["DESKTOP", "MOBILE"])
      assert.equal(after[key][device].approved._id, before[key][device].approved._id, `${key} ${device} must stay approved`);
  assert.notEqual(after.benefits.MOBILE.latest._id, before.benefits.MOBILE.latest._id);

  // Approve a new Hero (an edit with instructions) and publish version 2.
  ok(await admin.post(`/api/landing-pages/${logixA._id}/generations/${before.hero.MOBILE.approved._id}/edit`).send({ instructions: "Warmer evening light." }), 202);
  await drain();
  assert.equal(calls.at(-1).mode, "edit");
  assert.equal(calls.at(-1).images, 1);
  const edited = ok(await admin.get(`/api/landing-pages/${logixA._id}`)).generations.sections.hero.MOBILE.latest;
  assert.equal(edited.mode, "EDIT");
  assert.ok((await supertest(app).get(`/lp/${logixA.slug}/`)).text.includes(v1HeroUrl), "draft changes do not reach the live page");
  ok(await admin.post(`/api/landing-pages/${logixA._id}/generations/${edited._id}/approve`));
  ok(await admin.post(`/api/landing-pages/${logixA._id}/publish`));
  const v2 = (await supertest(app).get(`/lp/${logixA.slug}/`)).text;
  assert.ok(v2.includes(edited.asset.url) && !v2.includes(v1HeroUrl));

  // Restore version 1: a new version 3 with the version 1 content.
  const versions = ok(await admin.get(`/api/landing-pages/${logixA._id}/versions`));
  const restored = ok(await admin.post(`/api/landing-pages/${logixA._id}/versions/${versions.find((v) => v.number === 1)._id}/restore`));
  assert.equal(restored.page.publishedVersionNumber, 3);
  assert.ok((await supertest(app).get(`/lp/${logixA.slug}/`)).text.includes(v1HeroUrl));
});

test("an order through a new landing page reaches the ERP on hold, with page, version and no Purchase", async () => {
  const cfg = (await supertest(app).get(`/lp/${logixA.slug}/api/config`).expect(200)).body;
  assert.equal(cfg.available, true);
  assert.equal(cfg.shipping, "FULL");
  assert.equal(cfg.delivery.rates["16"].home, 600);
  const offer = cfg.offers.find((o) => o.label === "Stand NFC");
  const body = { offer: offer.key, quantity: 2, name: "Amine Client", phone: "0550 12 34 56", wilaya: "16", commune: commune16, method: "home", expected: { items: 7000 }, consent: false };
  const stale = await supertest(app).post(`/lp/${logixA.slug}/api/orders`).set("Idempotency-Key", randomUUID()).send({ ...body, expected: { items: 1 } });
  assert.equal(stale.status, 409);
  const key = randomUUID();
  const created = ok(await supertest(app).post(`/lp/${logixA.slug}/api/orders`).set("Idempotency-Key", key).send(body), 201);
  assert.equal(created.total, 7600);
  const again = ok(await supertest(app).post(`/lp/${logixA.slug}/api/orders`).set("Idempotency-Key", key).send(body));
  assert.equal(again.reference, created.reference);
  const order = await Order.findOne({ orderNumber: created.reference }).lean();
  assert.equal(String(order.organizationId), String(LEGACY_ORGANIZATION_ID));
  assert.equal(String(order.acquisition.landingPageId), logixA._id);
  assert.equal(order.acquisition.landingVersionNumber, 3);
  assert.equal(order.acquisition.landingVersion, "v3");
  assert.equal(order.confirmationHold, true);
  assert.equal(order.items[0].business, "LOGIX");
  assert.equal(order.acquisition.attributionMatch, "UNKNOWN");
  assert.equal(await MetaEvent.countDocuments({ orderId: order._id }), 0);
});

test("the existing workflow is preserved: Telegram routing, Shopify status, Purchase only after phone confirmation", async () => {
  const { NotificationOutbox } = await import("../src/models/telegram.js");
  const s = (await admin.get("/api/settings/meta/LOGIX")).body;
  ok(await admin.put("/api/settings/meta/LOGIX/profiles/new").send({ revision: s.revision, name: "Logix dataset", pixelId: "5555555555", serverEnabled: true, mode: "TEST", testEventCode: "TEST1" }));
  const profile = (await admin.get("/api/settings/meta/LOGIX")).body.profiles.find((p) => p.pixelId === "5555555555");
  const integ = ok(await admin.get(`/api/landing-pages/${logixA._id}/integrations`));
  const destination = integ.options.telegramDestinations[0]._id;
  ok(await admin.put(`/api/landing-pages/${logixA._id}/integrations`).send({
    revision: integ.revision, profileId: profile._id, enabled: true, events: ["PageView", "Lead"], telegramDestinationIds: [destination], shopifyEnabled: true,
  }));
  const cfg = (await supertest(app).get(`/lp/${logixA.slug}/api/config`)).body;
  assert.equal(cfg.tracking.pixelId, "5555555555");
  const created = ok(await supertest(app).post(`/lp/${logixA.slug}/api/orders`).set("Idempotency-Key", randomUUID()).send({
    offer: cfg.offers[0].key, quantity: 1, name: "Client Confirme", phone: "0551 22 33 44", wilaya: "16", commune: commune16, method: "home",
    consent: true, attribution: { utm_source: "facebook", fbp: "fb.1.1700000000000.123456" }, assignment: cfg.tracking.assignment,
  }), 201);
  const order = await Order.findOne({ orderNumber: created.reference }).lean();
  assert.deepEqual(order.acquisition.telegramDestinationIds, [destination]);
  assert.ok(await NotificationOutbox.countDocuments({ orderId: order._id }), "Telegram notification queued");
  assert.equal(order.shopify.status, "NOT_CONFIGURED", "Shopify follows the deployment's Shopify configuration");
  assert.equal(order.acquisition.tracking.datasetId, "5555555555");
  assert.equal(await MetaEvent.countDocuments({ orderId: order._id }), 0, "submission is never a Purchase");
  await admin.post(`/api/auto-orders/${order._id}/confirm`).send({ attested: true, revision: order.revision }).expect(200);
  const events = await MetaEvent.find({ orderId: order._id }).lean();
  assert.deepEqual(events.map((e) => [e.eventName, e.datasetId]), [["Purchase", "5555555555"]]);
});

test("a Tamqo lead page uses Tamqo's key and a no-delivery checkout", async (t) => {
  fakeOpenAI(t);
  ok(await admin.post(`/api/landing-pages/${tamqoPage._id}/generate`).send({}), 202);
  await drain();
  assert.equal(calls.length, 14);
  assert.ok(calls.every((c) => c.key === TAMQO_KEY));
  // A new brand configuration generates with GPT Image 2.6 Sunburst.
  assert.ok(calls.every((c) => c.model === "gpt-image-2.6-sunburst"));
  await approveAll(tamqoPage._id);
  ok(await admin.post(`/api/landing-pages/${tamqoPage._id}/publish`));
  const cfg = (await supertest(app).get(`/lp/${tamqoPage.slug}/api/config`).expect(200)).body;
  assert.equal(cfg.objective, "LEAD");
  assert.equal(cfg.shipping, "LOCATION");
  assert.equal(cfg.ui.submit, "Confirmer la commande");
  const created = ok(await supertest(app).post(`/lp/${tamqoPage.slug}/api/orders`).set("Idempotency-Key", randomUUID())
    .send({ offer: cfg.offers[0].key, quantity: 1, name: "Agence Test", phone: "0661 00 00 00", wilaya: "16", commune: commune16, message: "Rappel le matin", expected: { items: 4000 } }), 201);
  const order = await Order.findOne({ orderNumber: created.reference }).lean();
  assert.equal(order.deliveryCharged, 0);
  assert.equal(order.items[0].business, "TAMQO");
  assert.match(order.note, /Rappel le matin/);
});

test("failures never destroy results, ambiguous failures are never repeated automatically", async (t) => {
  fakeOpenAI(t, { fail: new OpenAIError("OpenAI did not answer in time.", { code: "TIMEOUT", ambiguous: true }) });
  const approvedBefore = ok(await admin.get(`/api/landing-pages/${logixB._id}`)).generations.sections.hero.MOBILE.approved;
  ok(await admin.post(`/api/landing-pages/${logixB._id}/generate`).send({ sections: ["hero"], devices: ["MOBILE"] }), 202);
  await drain();
  await drain();
  assert.equal(calls.length, 1, `no automatic retry: ${JSON.stringify(calls.map((c) => [c.mode, c.size]))}`);
  const failed = await withOrganization(LEGACY_ORGANIZATION_ID, () => LandingGeneration.findOne({ landingPageId: logixB._id, sectionKey: "hero" }).lean());
  assert.equal(failed.status, "FAILED");
  assert.equal(failed.error.ambiguous, true);
  assert.equal(ok(await admin.get(`/api/landing-pages/${logixB._id}`)).generations.sections.hero.MOBILE.approved, approvedBefore);
  // An explicit retry is a new request.
  fakeOpenAI(t);
  ok(await admin.post(`/api/landing-pages/${logixB._id}/generations/${failed._id}/retry`), 202);
  await drain();
  assert.equal(calls.length, 2, "the failed request plus the explicit retry");
  // A worker that stopped mid-request: the job fails visibly, no retry.
  const stuck = await withOrganization(LEGACY_ORGANIZATION_ID, () => LandingGeneration.create({
    landingPageId: logixB._id, brandCode: "LOGIX", sectionKey: "problem", device: "DESKTOP", status: "GENERATING", lockToken: "x", lockedUntil: new Date(Date.now() - 1000), model: "gpt-image-1", quality: "medium", size: "1536x1024",
  }));
  await sweepInterrupted();
  const swept = await withOrganization(LEGACY_ORGANIZATION_ID, () => LandingGeneration.findById(stuck._id).lean());
  assert.equal(swept.status, "FAILED");
  assert.equal(swept.error.code, "INTERRUPTED");
});

test("spending limits stop new generation requests", async () => {
  const config = ok(await admin.get("/api/ai-config")).brands.find((b) => b.brandCode === "LOGIX");
  ok(await admin.put("/api/ai-config/LOGIX").send({ revision: config.revision, monthlyLimitUsd: 0.01 }));
  const res = await admin.post(`/api/landing-pages/${logixB._id}/generate`).send({});
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "AI_LIMIT_REACHED");
  const again = ok(await admin.get("/api/ai-config")).brands.find((b) => b.brandCode === "LOGIX");
  ok(await admin.put("/api/ai-config/LOGIX").send({ revision: again.revision, monthlyLimitUsd: null }));
});

// Fake Marketing API: an agency ad account with one campaign and two ad sets.
function fakeMeta(t, { adsDestination } = {}) {
  t.mock.method(globalThis, "fetch", async (url) => {
    const u = new URL(String(url));
    assert.equal(u.hostname, "graph.facebook.com");
    const p = u.pathname.replace(/^\/v\d+\.0\//, "");
    if (p === "me/adaccounts") return Response.json({ data: [{ id: "act_777", name: "Agency account" }] });
    if (p === "act_777/campaigns") return Response.json({ data: [{ id: "500", name: "Spring", effective_status: "ACTIVE" }] });
    if (p === "500/adsets") return Response.json({ data: [{ id: "601", name: "Cafés", campaign_id: "500", account_id: "777" }, { id: "602", name: "Retail", campaign_id: "500", account_id: "777" }] });
    if (p === "601" || p === "602") return Response.json({ id: p, name: p === "601" ? "Cafés" : "Retail", campaign_id: "500", account_id: "777" });
    if (p === "500") return Response.json({ id: "500", name: "Spring", account_id: "777" });
    if (p.endsWith("/ads"))
      return Response.json({ data: [{ id: "9001", name: "Ad A", effective_status: "ACTIVE", creative: { object_story_spec: { link_data: { link: adsDestination || "https://shop.example.test/lp/nfc-stands-for-cafes/?utm_source=fb" } } } }] });
    throw new Error(`Unexpected Graph path ${p}`);
  });
}

let grant;
test("an authorized external ad account serves several pages; one active ad set per page; history kept", async (t) => {
  fakeMeta(t);
  const connection = await withOrganization(LEGACY_ORGANIZATION_ID, () =>
    MetaConnection.create({ name: "Agency X", ownerType: "EXTERNAL", ownerName: "Agency X", credential: encryptCredentials({ token: "agency-token" }), hasToken: true }));
  grant = ok(await admin.post("/api/meta-assets/grants").send({ kind: "AD_ACCOUNT", assetId: "act_777", connectionId: String(connection._id), ownerType: "EXTERNAL", ownerName: "Agency X", authorizedBrandCodes: ["LOGIX"] }), 201);
  // Tamqo is not authorized yet.
  const denied = await admin.post(`/api/landing-pages/${tamqoPage._id}/ad-associations`).send({ grantId: grant._id, campaignId: "500", adSetId: "601" });
  assert.equal(denied.status, 403);
  // Two Logix pages share one ad set.
  ok(await admin.post(`/api/landing-pages/${logixA._id}/ad-associations`).send({ grantId: grant._id, campaignId: "500", adSetId: "601" }), 201);
  ok(await admin.post(`/api/landing-pages/${logixB._id}/ad-associations`).send({ grantId: grant._id, campaignId: "500", adSetId: "601" }), 201);
  const wrongCampaign = await admin.post(`/api/landing-pages/${logixB._id}/ad-associations`).send({ grantId: grant._id, campaignId: "999", adSetId: "602" });
  assert.equal(wrongCampaign.status, 422);
  const verified = ok(await admin.post(`/api/landing-pages/${logixA._id}/ad-associations/verify`));
  assert.equal(verified.verification.state, "MATCH");
  const otherPage = ok(await admin.post(`/api/landing-pages/${logixB._id}/ad-associations/verify`));
  assert.equal(otherPage.verification.state, "MISMATCH");

  // Attribution: an ad click from the configured ad set.
  const cfg = (await supertest(app).get(`/lp/${logixA.slug}/api/config`)).body;
  const body = (adset) => ({ offer: cfg.offers[0].key, quantity: 1, name: "Visiteur Pub", phone: "0770 11 22 33", wilaya: "16", commune: commune16, method: "desk", consent: true, attribution: { utm_source: "facebook", adset_id: adset, fbclid: "abc" } });
  const first = ok(await supertest(app).post(`/lp/${logixA.slug}/api/orders`).set("Idempotency-Key", randomUUID()).send(body("601")), 201);
  let order = await Order.findOne({ orderNumber: first.reference }).lean();
  assert.equal(order.acquisition.attributionMatch, "CONFIGURED_AD_SET");
  assert.equal(order.acquisition.adAssociation.adSetId, "601");

  // Changing the association ends the previous one and keeps history.
  ok(await admin.post(`/api/landing-pages/${logixA._id}/ad-associations`).send({ grantId: grant._id, campaignId: "500", adSetId: "602" }), 201);
  const all = await withOrganization(LEGACY_ORGANIZATION_ID, () => LandingAdAssociation.find({ landingPageId: logixA._id }).lean());
  assert.equal(all.length, 2);
  assert.equal(all.filter((a) => a.active).length, 1);
  assert.ok(all.find((a) => a.adSetId === "601").endedAt);
  await assert.rejects(withOrganization(LEGACY_ORGANIZATION_ID, () =>
    LandingAdAssociation.create({ landingPageId: logixA._id, adAccountId: "777", campaignId: "500", adSetId: "603", active: true })), /duplicate key|E11000/);
  // Earlier orders keep their attribution; new clicks from 601 are "other".
  order = await Order.findOne({ orderNumber: first.reference }).lean();
  assert.equal(order.acquisition.adAssociation.adSetId, "601");
  const second = ok(await supertest(app).post(`/lp/${logixA.slug}/api/orders`).set("Idempotency-Key", randomUUID()).send({ ...body("601"), name: "Second Visiteur" }), 201);
  assert.equal((await Order.findOne({ orderNumber: second.reference }).lean()).acquisition.attributionMatch, "OTHER_AD_SET");

  // Authorizing Tamqo explicitly lets its page use the agency account.
  ok(await admin.patch(`/api/meta-assets/grants/${grant._id}`).send({ authorizedBrandCodes: ["LOGIX", "TAMQO"] }));
  ok(await admin.post(`/api/landing-pages/${tamqoPage._id}/ad-associations`).send({ grantId: grant._id, campaignId: "500", adSetId: "601" }), 201);
});

test("spend is attributed per ad destination, never by splitting a shared ad set", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => {
    const u = new URL(String(url));
    const p = u.pathname.replace(/^\/v\d+\.0\//, "");
    if (p === "act_777/insights") return Response.json({ data: [{ ad_id: "9001", spend: "1200.50", account_currency: "DZD" }, { ad_id: "9002", spend: "300", account_currency: "DZD" }] });
    if (p.endsWith("/ads"))
      return Response.json({ data: [
        { id: "9001", name: "Ad A", creative: { object_story_spec: { link_data: { link: "https://shop.example.test/lp/nfc-stands-for-cafes/" } } } },
        { id: "9002", name: "Ad B", creative: {} },
      ] });
    throw new Error(`Unexpected ${p}`);
  });
  const report = ok(await admin.get("/api/landing-pages/performance?brand=LOGIX&period=30d"));
  const a = report.rows.find((r) => r._id === logixA._id);
  const b = report.rows.find((r) => r._id === logixB._id);
  assert.equal(a.spend.state, "MEASURED");
  assert.ok(a.spend.amount >= 1200.5);
  assert.equal(b.spend.amount, 0);
  assert.ok(b.spend.unattributed > 0);
  assert.equal(b.roas, null);
  assert.ok(a.submitted >= 3 && a.visits >= 0);
});

test("a dataset of another brand is usable only when shared explicitly", async (t) => {
  fakeOpenAI(t);
  ok(await admin.post(`/api/landing-pages/${logixB._id}/generate`).send({}), 202);
  await drain();
  const s = (await admin.get("/api/settings/meta/TAMQO")).body;
  ok(await admin.put("/api/settings/meta/TAMQO/profiles/new").send({ revision: s.revision, name: "Tamqo dataset", pixelId: "4444444444" }));
  const tamqoProfile = (await admin.get("/api/settings/meta/TAMQO")).body.profiles[0];
  const integ = ok(await admin.get(`/api/landing-pages/${logixB._id}/integrations`));
  assert.ok(!integ.options.datasets.some((d) => d.profileId === tamqoProfile._id));
  const denied = await admin.put(`/api/landing-pages/${logixB._id}/integrations`).send({ revision: integ.revision, profileId: tamqoProfile._id, profileWorkspaceId: "TAMQO", enabled: true, events: ["PageView"] });
  assert.equal(denied.status, 403);
  ok(await admin.post("/api/meta-assets/grants").send({ kind: "DATASET", workspaceId: "TAMQO", profileId: tamqoProfile._id, authorizedBrandCodes: ["LOGIX"] }), 201);
  const again = ok(await admin.get(`/api/landing-pages/${logixB._id}/integrations`));
  assert.ok(again.options.datasets.some((d) => d.profileId === tamqoProfile._id && d.ownerBrandCode === "TAMQO"));
  ok(await admin.put(`/api/landing-pages/${logixB._id}/integrations`).send({ revision: again.revision, profileId: tamqoProfile._id, profileWorkspaceId: "TAMQO", enabled: true, events: ["PageView", "Lead"] }));
  await approveAll(logixB._id);
  ok(await admin.post(`/api/landing-pages/${logixB._id}/publish`));
  const cfg = (await supertest(app).get(`/lp/${logixB.slug}/api/config`)).body;
  assert.equal(cfg.tracking.pixelId, "4444444444");
});

test("duplicate, preview, unpublish and archive", async () => {
  const copy = ok(await admin.post(`/api/landing-pages/${logixA._id}/duplicate`).send({ name: "Cafés — angle 2" }), 201);
  const editor = ok(await admin.get(`/api/landing-pages/${copy._id}`));
  assert.equal(editor.page.status, "DRAFT");
  assert.equal(editor.validation.ready, true, "approved compositions are carried over");
  const { url } = ok(await admin.post(`/api/landing-pages/${copy._id}/preview-token`));
  const preview = await supertest(app).get(url).expect(200);
  assert.match(preview.text, /noindex/);
  assert.equal(preview.headers["x-frame-options"], "SAMEORIGIN");
  await supertest(app).post(`${url}api/orders`).set("Idempotency-Key", randomUUID()).send({}).expect(403);
  await supertest(app).get(`/lp/${copy.slug}/`).expect(404);
  ok(await admin.post(`/api/landing-pages/${logixB._id}/unpublish`));
  await supertest(app).get(`/lp/${logixB.slug}/`).expect(404);
  const record = (await MetaWorkspace.findOne({ "pages._id": logixB._id }).lean()).pages.find((p) => String(p._id) === logixB._id);
  assert.equal(record.intakeEnabled, false);
  ok(await admin.post(`/api/landing-pages/${copy._id}/archive`));
  const list = ok(await admin.get("/api/landing-pages"));
  assert.ok(!list.items.some((p) => p._id === copy._id));
});

test("organizations are isolated: pages, AI keys and public addresses", async (t) => {
  fakeOpenAI(t);
  await PlatformSetting.updateOne({ _id: "platform" }, { $set: { publicSignupEnabled: true } }, { upsert: true });
  shopOwner = supertest.agent(app);
  ok(await shopOwner.post("/api/auth/signup").send({ name: "Shop", email: "owner@atlas.test", password }));
  const shop = ok(await shopOwner.post("/api/organizations").send({ name: "Atlas Shop", businessModel: "ecommerce", brandName: "Atlas" }), 201);
  assert.equal((await shopOwner.get(`/api/landing-pages/${logixA._id}`)).status, 404);
  assert.ok(!ok(await shopOwner.get("/api/landing-pages")).items.some((p) => p.brandCode === "LOGIX"));
  assert.equal((await shopOwner.put("/api/ai-config/LOGIX").send({ revision: -1, apiKey: ATLAS_KEY })).status, 403);
  const item = ok(await shopOwner.post("/api/org/catalog").send({ brandCode: "ATLAS", name: "Lamp", productType: "PHYSICAL", price: 5000 }), 201);
  const page = ok(await shopOwner.post("/api/landing-pages").send({ brandCode: "ATLAS", name: "Lamp for bedrooms", productIds: [item._id] }), 201);
  // The slug is global: a second organization cannot take a used address.
  assert.equal((await shopOwner.post("/api/landing-pages").send({ brandCode: "ATLAS", name: "Another page", slug: logixA.slug })).status, 409);
  // No Atlas key yet: Logix's key is never used for Atlas.
  assert.equal((await shopOwner.post(`/api/landing-pages/${page._id}/generate`).send({ sections: ["hero"] })).body.error.code, "AI_NOT_CONFIGURED");
  ok(await shopOwner.put("/api/ai-config/ATLAS").send({ revision: -1, apiKey: ATLAS_KEY }));
  ok(await shopOwner.post(`/api/landing-pages/${page._id}/generate`).send({ sections: ["hero"], devices: ["MOBILE"] }), 202);
  await drain();
  assert.deepEqual(calls.map((c) => c.key), [ATLAS_KEY]);
  const stored = await runUnscoped(() => LandingPage.findById(page._id).lean());
  assert.equal(String(stored.organizationId), shop._id);
  assert.equal((await admin.get(`/api/landing-pages/${page._id}`)).status, 404);
});
