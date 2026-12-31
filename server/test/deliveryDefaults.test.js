// Default wilayas, communes and ABEX delivery rates of new organizations.
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import axios from "axios";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import supertest from "supertest";
import { app } from "../src/app.js";
import { seed } from "../src/seed.js";
import { migrate } from "../src/migrate.js";
import { Wilaya, OrderSource } from "../src/models/index.js";
import { DeliveryAgency, DeliveryRate } from "../src/models/delivery.js";
import { PlatformSetting } from "../src/platform/models.js";
import { LEGACY_ORGANIZATION_ID } from "../src/core/tenancy/legacy.js";
import { withOrganization } from "../src/core/tenancy/context.js";
import { ALGERIA, defaultWilayas, referenceCommunes, regionsFor } from "../src/data/algeria.js";
import { regions } from "../src/services/landing/regions.js";
import { abexRatesByWilaya, backfillDeliveryDefaults } from "../src/services/delivery/deliveryDefaults.js";
import { AbexClient } from "../src/services/delivery/abexClient.js";

let replica, previousKey;
const password = "test-only-password";
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body;
};
async function company(slug, name, businessModel) {
  const agent = supertest.agent(app);
  ok(await agent.post("/api/auth/signup").send({ name: slug, email: `${slug}@defaults.test`, password }));
  const org = ok(await agent.post("/api/organizations").send({ name, businessModel, brandName: name }), 201);
  return { agent, id: org._id, in: (fn) => withOrganization(org._id, fn) };
}
const rateOf = async (agencyId, code) =>
  DeliveryRate.findOne({ agencyId, wilayaId: (await Wilaya.findOne({ agencyId: code }))._id }).lean();
const row = (code, name, home, desk, level = "wilaya") => ({
  toTerritoryId: uuid(code + (level === "wilaya" ? 0 : 5000)), toTerritoryCode: code, toTerritoryName: name, toTerritoryLevel: level,
  deliveryPrices: [{ deliveryType: "home", price: home }, { deliveryType: "pickup-point", price: desk }, { deliveryType: "return", price: 150 }],
});
function mockAbex(t, handler) {
  t.mock.method(axios, "create", (defaults) => ({ defaults, request: async (req) => ({ status: 200, data: await handler(req) }) }));
}
const credentials = { apiKey: "unit-key", tenantId: "unit-tenant" };

before(async () => {
  previousKey = process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY;
  process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY = "c4".repeat(32);
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  await mongoose.connect(replica.getUri("test_delivery_defaults"));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  await seed();
  await OrderSource.create({ name: "Messages", isDefault: true });
  await migrate();
  await PlatformSetting.updateOne({ _id: "platform" }, { $set: { publicSignupEnabled: true } }, { upsert: true });
}, { timeout: 300000 });
after(async () => {
  if (previousKey === undefined) delete process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY;
  else process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY = previousKey;
  await mongoose.disconnect();
  await replica?.stop();
});

test("the reference holds 69 wilayas, 1,541 communes and a rate for each wilaya", () => {
  assert.deepEqual(ALGERIA.map((w) => Number(w.code)), Array.from({ length: 69 }, (_, i) => i + 1));
  assert.equal(ALGERIA.flatMap((w) => w.communes).length, 1541);
  assert.ok(ALGERIA.every((w) => w.name && w.nameArabic && w.communes.every(([fr, ar]) => fr && ar)));
  const list = defaultWilayas();
  const of = (code) => list.find((w) => w.agencyId === code);
  assert.deepEqual([of("16").homeShippingPrice, of("16").deskShippingPrice], [400, 300]);
  // A new wilaya has the rate of the one it was separated from.
  assert.deepEqual([of("59").homeShippingPrice, of("59").deskShippingPrice], [of("03").homeShippingPrice, of("03").deskShippingPrice]);
  assert.deepEqual(list.filter((w) => !w.active).map((w) => w.agencyId), ["33", "37", "50", "56"]);
  // With 58 wilayas the communes stay where they were.
  assert.equal(referenceCommunes("03", ["03", "59"]).length, 12);
  assert.equal(referenceCommunes("03", ["03", "58"]).length, 24);
  assert.equal(regionsFor(["16", "58"]), regions());
  assert.equal(regionsFor(["16", "69"]).length, 69);
});

test("a new shipping business is ready to take orders at the default rates", async () => {
  const shop = await company("shop", "Atlas", "ecommerce");
  const wilaya = await shop.in(async () => {
    assert.equal(await Wilaya.countDocuments(), 69);
    const agency = await DeliveryAgency.findOne({ code: "MANUAL" });
    assert.equal(await DeliveryRate.countDocuments({ agencyId: agency._id }), 69);
    return Wilaya.findOne({ agencyId: "59" }).lean();
  });
  const communes = ok(await shop.agent.get(`/api/config/wilayas/${wilaya._id}/communes?business=ATLAS`));
  assert.equal(communes.source, "REFERENCE");
  assert.ok(communes.communes.some((c) => c.name === "Aflou" && c.nameArabic));
  const item = ok(await shop.agent.post("/api/org/catalog").send({ brandCode: "ATLAS", name: "Lamp", productType: "PHYSICAL", price: 1000 }), 201);
  const order = ok(
    await shop.agent.post("/api/orders").send({
      customer: { name: "Default Rate", phoneA: "0550000001" },
      location: { wilayaId: String(wilaya._id), commune: "Aflou", address: "Rue 1" },
      items: [{ business: "ATLAS", catalogItemId: item._id, quantity: 1 }],
      delivery: { type: "HOME" },
      payment: { method: "COD" },
    }),
    201,
  );
  assert.equal(order.totalOrderValue, 1950);
  // Another organization cannot read it.
  const other = await company("other", "Other", "ecommerce");
  assert.equal((await other.agent.get(`/api/config/wilayas/${wilaya._id}/communes`)).status, 404);
});

test("a business without shipping gets the list when it starts delivering", async () => {
  const digital = await company("digital", "Cloudly", "digital");
  assert.equal(await digital.in(() => Wilaya.countDocuments()), 0);
  ok(await digital.agent.put("/api/org/modules").send({ modules: ["marketing", "delivery"] }));
  assert.equal(await digital.in(() => Wilaya.countDocuments()), 69);
  // The first agency gets the rates.
  const agency = ok(await digital.agent.post("/api/delivery-agencies").send({ name: "Courier", code: "COURIER", businesses: ["CLOUDLY"], integrationType: "MANUAL" }), 201);
  assert.equal((await digital.in(() => rateOf(agency._id, "16"))).homePrice, 400);
});

test("startup completes only the organizations that deliver and have no list", async () => {
  const orbit = await company("orbit", "Orbit v2", "digital");
  const idle = await company("idle", "Idle", "digital");
  const own = await company("own", "Own", "ecommerce");
  const agency = await orbit.in(() =>
    DeliveryAgency.create({ name: "ABEX", code: "ABEX", businesses: ["ORBIT_V2"], integrationType: "API", apiProvider: "ABEX" }));
  // An existing business with a single hand-made wilaya and no rate.
  await own.in(async () => {
    await DeliveryRate.deleteMany({});
    await Wilaya.deleteMany({ agencyId: { $ne: "16" } });
    await Wilaya.updateOne({ agencyId: "16" }, { $set: { homeShippingPrice: 123 } });
  });
  const legacy = () => withOrganization(LEGACY_ORGANIZATION_ID, async () => [await Wilaya.find().sort("_id").lean(), await DeliveryRate.find().sort("_id").lean()]);
  const before = await legacy();
  assert.equal(await backfillDeliveryDefaults(), 1);
  assert.equal(await backfillDeliveryDefaults(), 0);
  assert.deepEqual(await legacy(), before);
  assert.equal(before[0].length, 58);
  assert.equal(await idle.in(() => Wilaya.countDocuments()), 0);
  assert.deepEqual(await own.in(async () => [await Wilaya.countDocuments(), (await Wilaya.findOne()).homeShippingPrice, await DeliveryRate.countDocuments()]), [1, 123, 0]);
  assert.deepEqual(await orbit.in(async () => [await Wilaya.countDocuments(), (await rateOf(agency._id, "12")).deskPrice]), [69, 500]);
});

test("ABEX rates are matched by wilaya code, and the supplier's own wilaya by its communes", () => {
  const read = (r) => ({ name: r.toTerritoryName, code: r.toTerritoryCode, level: r.toTerritoryLevel, prices: r.deliveryPrices });
  const rates = abexRatesByWilaya([
    row(1, "Adrar", 1250, 900), row(57, "El Meghaier", 950, 1),
    row(1601, "Hussein Dey", 410, 310, "commune"), row(1602, "Reghaia", 410, 310, "commune"), row(1603, "Kouba", 500, 310, "commune"),
  ].map(read));
  assert.deepEqual(Object.fromEntries(rates), { "01": { home: 1250, desk: 900 }, 57: { home: 950, desk: 0 }, 16: { home: 410, desk: 310 } });
  // Without codes, names are used. Unknown names are ignored.
  const named = abexRatesByWilaya([{ name: "Bejaïa", prices: [{ deliveryType: "home", price: 800, discountedPriceTtc: 700 }] }, { name: "Nowhere", prices: [] }]);
  assert.deepEqual(Object.fromEntries(named), { "06": { home: 700, desk: 0 } });
});

test("an ABEX agency starts with live rates, and refreshes them only on request", async (t) => {
  let home = 880, down = false;
  mockAbex(t, (req) => {
    assert.equal(req.url, "/api/v1/delivery-pricing/rates");
    assert.equal(req.headers["X-Api-Key"], credentials.apiKey);
    if (down) throw Object.assign(new Error("down"), { response: { status: 401 } });
    return { rates: [row(3, "Laghouat", home, 510), row(33, "Illizi", 1400, 900), row(1, "Hussein Dey", 420, 320, "commune")] };
  });
  const live = await company("live", "Live", "ecommerce");
  const body = { name: "ABEX", code: "ABEX", businesses: ["LIVE"], integrationType: "API", apiProvider: "ABEX", credentials };
  const agency = ok(await live.agent.post("/api/delivery-agencies").send(body), 201);
  const prices = (code) => live.in(async () => {
    const r = await rateOf(agency._id, code);
    return [r.homePrice, r.deskPrice, r.active];
  });
  assert.deepEqual(await prices("03"), [880, 510, true]);
  assert.deepEqual(await prices("59"), [880, 510, true]);
  assert.deepEqual(await prices("16"), [420, 320, true]);
  // A wilaya nobody delivered to opens, and one ABEX does not price keeps its default.
  assert.deepEqual(await prices("33"), [1400, 900, true]);
  assert.equal(await live.in(async () => (await Wilaya.findOne({ agencyId: "33" })).active), true);
  assert.deepEqual(await prices("31"), [800, 450, true]);

  home = 990;
  await live.in(async () => DeliveryRate.updateOne({ _id: (await rateOf(agency._id, "33"))._id }, { $set: { active: false } }));
  assert.equal((await prices("03"))[0], 880);
  const applied = ok(await live.agent.post(`/api/delivery-agencies/${agency._id}/provider-rates/apply`));
  assert.equal(applied.updated, 2);
  assert.equal(applied.total, 4);
  assert.deepEqual(await prices("03"), [990, 510, true]);
  assert.deepEqual(await prices("33"), [1400, 900, false], "a rate the user disabled stays disabled");
  const manual = await live.in(() => DeliveryAgency.findOne({ code: "MANUAL" }));
  assert.equal((await live.agent.post(`/api/delivery-agencies/${manual._id}/provider-rates/apply`)).status, 409);

  // ABEX refuses the credentials: the agency is still created, at the default rates.
  down = true;
  const second = ok(await live.agent.post("/api/delivery-agencies").send({ ...body, code: "ABEX_2" }), 201);
  assert.equal((await live.in(() => rateOf(second._id, "31"))).homePrice, 800);
  assert.equal((await live.agent.post(`/api/delivery-agencies/${second._id}/provider-rates/apply`)).body.error.code, "ABEX_AUTHENTICATION");
});

test("orders to a wilaya created in 2026 use the communes ABEX files under its parent", async (t) => {
  const parent = { id: uuid(3), code: 3, level: "wilaya", name: "Laghouat", parentId: null };
  const commune = (n, name, nameArabic) => ({ id: uuid(n), name, nameArabic, level: "commune", parentId: parent.id, delivery: { hasHomeDelivery: true, hasPickupPoint: true } });
  mockAbex(t, ({ data }) => {
    const { field, value } = data.advancedFilter;
    const items = field === "code" ? (value === 3 ? [parent] : []) : [commune(31, "Laghouat", "الأغواط"), commune(32, "Aflou", "أفلو")];
    return { items, pageNumber: data.pageNumber, pageSize: data.pageSize, totalCount: items.length, hasNext: false };
  });
  const client = new AbexClient({ credentials });
  const names = async (agencyId) => (await client.communeOptions({ _id: "64a000000000000000000059", agencyId }, "HOME")).map((c) => c.name);
  assert.deepEqual(await names("59"), ["Aflou"]);
  assert.deepEqual(await names("03"), ["Aflou", "Laghouat"]);
  assert.deepEqual(await names("99"), []);
});
