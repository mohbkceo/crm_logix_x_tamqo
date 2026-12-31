// Form logic of the external landing page wizard and Integration Center
// (client/src/modules/landing/external/model.js). It has no React or browser
// dependency, so it runs with the server suite.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  amount, commercePatch, commerceProblems, configurationText, emptyGeneral, environmentText, fieldKey, generalPatch, generalProblems, newProduct, promptState,
  readCommerce, readTracking, shipsAnything, trackingPatch, trackingProblems, visibleEvents,
} from "../../client/src/modules/landing/external/model.js";
import { updateBody } from "../src/modules/landing/external/service.js";

const catalog = [
  { _id: "a".repeat(24), name: "Plaque Standard", price: 2900, requiresShipping: true, variants: [], images: [] },
  { _id: "b".repeat(24), name: "Annual plan", price: 2500, requiresShipping: false, variants: [], images: [] },
];
const blank = () => readCommerce({ page: { external: {} }, record: { products: [] } });

test("general information: only a name and a valid address are needed", () => {
  assert.deepEqual(Object.keys(generalProblems(emptyGeneral())), ["name", "url"]);
  const draft = { ...emptyGeneral("LOGIX"), name: " Annual ", url: "https://example.com/a?utm=1" };
  assert.deepEqual(generalProblems(draft), {});
  assert.equal(generalPatch(draft).name, "Annual");
  assert.ok(!("currency" in generalPatch(draft)), "an empty currency is inherited by the server");
  assert.ok(generalProblems({ ...draft, url: "http://example.com" }).url);
});

test("products: keys are readable and unique, empty fields are not zero", () => {
  const c = blank();
  c.products.push(newProduct(catalog[0], c.products));
  c.products.push(newProduct(catalog[0], c.products));
  assert.deepEqual(c.products.map((p) => p.key), ["plaque-standard", "plaque-standard-2"]);
  const patch = commercePatch(c);
  assert.equal(patch.products[0].unitPrice, null);
  assert.equal(patch.products[0].maxQuantity, null);
  assert.equal(commercePatch({ ...c, products: [{ ...c.products[0], unitPrice: "0" }] }).products[0].unitPrice, 0);
  // What the forms send is what the API accepts.
  assert.ok(updateBody.safeParse({ version: 1, commerce: patch }).success);
});

test("shipping settings concern shipped products only", () => {
  const c = blank();
  c.products = [newProduct(catalog[1], [])];
  assert.equal(shipsAnything(c, catalog), false);
  c.products.push(newProduct(catalog[0], c.products));
  assert.equal(shipsAnything(c, catalog), true);
  assert.deepEqual(commercePatch({ ...c, shipping: { ...c.shipping, overrides: [{ wilayaCode: "16", home: "350", desk: "" }, { wilayaCode: "31", home: "", desk: "" }] } }).shipping.overrides, [{ wilayaCode: "16", home: 350, desk: null }]);
});

test("mistakes are explained before saving", () => {
  const c = blank();
  assert.deepEqual(commerceProblems(c), []);
  assert.deepEqual(commerceProblems(c, { required: true }), ["Select at least one product."]);
  c.products = [{ ...newProduct(catalog[0], []), minQuantity: "5", maxQuantity: "2", unitPrice: "-1" }];
  c.shipping = { ...c.shipping, home: false, desk: false, free: { mode: "MIN_SUBTOTAL", minimum: "" } };
  c.fields = { ...c.fields, custom: [{ key: "size", label: "Size", type: "SELECT", required: true, options: "Small" }] };
  assert.equal(commerceProblems(c).length, 5);
  assert.equal(fieldKey("Taille du café"), "taille_du_cafe");
  assert.equal(fieldKey("Size", ["size"]), "size_2");
  assert.match(fieldKey("المقاس"), /^[a-z][a-z0-9_]*$/);
});

test("Meta can be skipped; a connection needs a dataset", () => {
  const t = readTracking({ page: { external: {} }, record: {} });
  assert.equal(t.choice, "SKIPPED");
  assert.deepEqual(trackingProblems(t), []);
  assert.ok(!("profileId" in trackingPatch(t)));
  const connected = { ...t, choice: "CONNECTED" };
  assert.equal(trackingProblems(connected).length, 1);
  assert.deepEqual(trackingPatch({ ...connected, dataset: `ORBITAL|${"c".repeat(24)}` }).profileId, "c".repeat(24));
  assert.ok(!visibleEvents(false).includes("SubscriptionActivated"));
  assert.ok(visibleEvents(true).includes("SubscriptionActivated"));
});

test("copied configuration never contains a secret unless it was just issued", () => {
  const connection = { origin: "https://erp.example.test", baseUrl: "https://erp.example.test/api/intake/v1", apiVersion: "v1", environment: "production" };
  assert.equal(environmentText(connection, "page1"), "LOGIX_ERP_URL=https://erp.example.test\nLOGIX_ERP_PAGE_ID=page1\nLOGIX_ERP_PAGE_SECRET=YOUR_PRIVATE_SECRET");
  assert.ok(environmentText(connection, "page1", "lpk_new").endsWith("=lpk_new"));
  const text = configurationText({ page: { _id: "p", name: "A", url: "https://a", external: { currency: "DZD" } }, organization: { _id: 1, name: "O" }, brand: { _id: 2, code: "B", name: "B" }, connection: { ...connection, secret: "lpk_x" }, products: [], capabilities: { orders: true, desks: false } });
  assert.ok(!text.includes("lpk_"));
  assert.deepEqual(JSON.parse(text).capabilities, ["orders"]);
});

test("prompt editor: edits are tracked against what is saved", () => {
  const generated = { generated: "Generated", custom: null };
  assert.deepEqual(promptState(generated, null), { value: "Generated", saved: "Generated", dirty: false, custom: false, characters: 9 });
  assert.equal(promptState(generated, "Mine").dirty, true);
  const custom = { generated: "Generated again", custom: "Mine" };
  assert.equal(promptState(custom, null).value, "Mine", "a new configuration never replaces the edits");
  assert.equal(promptState(custom, "").dirty, true);
});

test("an unknown amount is not displayed as zero", () => {
  assert.equal(amount(null), "—");
  assert.equal(amount(0), "0 DA");
  assert.equal(amount(1500, "EUR"), "1,500 EUR");
});

test("subscription delivery options round-trip through the wizard and inherit the catalog by default", () => {
  const c = blank();
  const plan = catalog[1];
  for (const mode of [true, false, null]) {
    c.products = [{ ...newProduct(plan, []), subscriptionShipping: mode }];
    const { commerce } = updateBody.parse({ version: 1, commerce: commercePatch(c) });
    const saved = readCommerce({ page: { external: commerce }, record: commerce });
    assert.equal(saved.products[0].subscriptionShipping, mode);
    assert.equal(shipsAnything(saved, catalog), mode ?? false);
    assert.equal(shipsAnything(saved, [{ ...plan, requiresShipping: true }]), mode ?? true);
  }
});
