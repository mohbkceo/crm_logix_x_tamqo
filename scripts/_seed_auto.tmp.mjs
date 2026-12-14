// Temporary local-only demo data for the browser check. Deleted after use.
import mongoose from "mongoose";
import supertest from "supertest";
import { randomUUID } from "node:crypto";
process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY = "57c3a21111453617ce8722f21eace6fa3e3c64bf066265c9c1267927f37c5ff2";
const { signIntake } = await import("../server/src/services/intake/intakeService.js");
const { LogixProduct, OrderSource } = await import("../server/src/models/index.js");
await mongoose.connect("mongodb://127.0.0.1:27038/tamqo_logix?replicaSet=rs0&directConnection=true");
const plaque = (await LogixProduct.findOne({ name: "Plaque NFC" })) || (await LogixProduct.create({ name: "Plaque NFC", price: 2900 }));
const stand = (await LogixProduct.findOne({ name: "Stand NFC" })) || (await LogixProduct.create({ name: "Stand NFC", price: 3500 }));
if (!(await OrderSource.exists({}))) await OrderSource.create({ name: "Landing page", isDefault: true });
const api = supertest.agent("http://127.0.0.1:4000");
await api.post("/api/auth/login").send({ email: "admin@local.test", password: "local-development-password" }).expect(200);
const base = "/api/settings/meta/LOGIX";
let s = (await api.get(base).expect(200)).body;
if (!s.profiles.length) s = (await api.put(base + "/profiles/new").send({ revision: s.revision, name: "Plaques dataset", pixelId: "111222333", browserEnabled: true, serverEnabled: true, mode: "TEST", testEventCode: "TEST4821", domains: ["nfc.logixdz.com"] }).expect(200)).body;
if (!s.pages.length) s = (await api.put(base + "/pages/new").send({
  revision: s.revision, name: "Plaques NFC · Offer 01", url: "https://nfc.logixdz.com/", enabled: true, events: ["PageView", "InitiateCheckout", "Lead"],
  profileId: s.profiles[0]._id, intakeEnabled: true, landingVersion: "offer01",
  products: [
    { key: "plaque:standard", label: "Plaque NFC · Standard", catalogItemId: String(plaque._id), unitPrice: 2900 },
    { key: "plaque:custom", label: "Plaque NFC · Custom", catalogItemId: String(plaque._id), unitPrice: 3200 },
    { key: "stand:standard", label: "Stand NFC · Standard", catalogItemId: String(stand._id), unitPrice: 3500 },
  ],
}).expect(200)).body;
const issued = (await api.post(`${base}/pages/${s.pages[0]._id}/secret`).send({ revision: s.revision }).expect(200)).body;
const page = issued.pages[0], secret = issued.issued.secret;
const P = "/api/intake/v1/orders";
const people = [["Hind Chemirik", "0550123456", "16", "plaque:standard", 2], ["Yacine Bensaid", "0661234567", "31", "plaque:custom", 1],
  ["Amina Kaci", "0770112233", "06", "stand:standard", 1], ["Karim Ouali", "0555998877", "25", "plaque:standard", 3],
  ["Sara Medjber", "0698001122", "09", "plaque:custom", 2], ["Nassim Hadj", "0550123456", "16", "plaque:standard", 1]];
const refs = [];
for (const [name, phone, wilaya, key, quantity] of people) {
  const body = JSON.stringify({ items: [{ key, quantity }], customer: { name, phone, shop: "" }, shipping: { wilayaCode: wilaya, commune: "Centre", method: "home" },
    consent: true, attribution: { utm_source: "facebook", utm_campaign: "plaques-dec", campaign_id: "120200000001" } });
  const ts = Math.floor(Date.now() / 1000);
  const r = await supertest("http://127.0.0.1:4000").post(P).set("Content-Type", "application/json").set("X-Logix-Page", page._id)
    .set("X-Logix-Timestamp", String(ts)).set("X-Logix-Signature", signIntake(secret, { timestamp: ts, method: "POST", path: P, body })).set("Idempotency-Key", randomUUID()).send(body);
  if (r.status >= 300) throw new Error(r.status + " " + JSON.stringify(r.body));
  refs.push(r.body.reference);
}
const list = (await api.get("/api/auto-orders?queue=all").expect(200)).body;
const byRef = Object.fromEntries((list.items || list.rows || []).map((o) => [o.orderNumber, o._id]));
await api.post(`/api/auto-orders/${byRef[refs[1]]}/outcome`).send({ status: "NO_ANSWER" }).expect((r) => r.status < 300 || console.log(r.body));
await api.post(`/api/auto-orders/${byRef[refs[2]]}/outcome`).send({ status: "CALLBACK", callbackAt: new Date(Date.now() + 3600e3).toISOString() }).expect((r) => r.status < 300 || console.log(r.body));
await api.post(`/api/auto-orders/${byRef[refs[3]]}/confirm`).send({ attested: true, note: "Confirmed by phone" }).expect((r) => r.status < 300 || console.log(r.body));
console.log("seeded", refs.join(", "));
await mongoose.disconnect();
