// Browser check of external landing pages, on an isolated in-memory database:
// an organization connects a page with the wizard, and a separate sample
// website (its own process, using the client code generated in the AI prompt)
// calls the ERP. Meta, Telegram, Shopify and couriers are never contacted.
// Needs a client build: npm run build -w client
import { chromium, expect } from "@playwright/test";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose from "mongoose";
import supertest from "supertest";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const PORT = 4027;
const ORIGIN = `http://127.0.0.1:${PORT}`;
Object.assign(process.env, { NODE_ENV: "test", CLIENT_URL: ORIGIN, INTAKE_PUBLIC_ORIGIN: "", DELIVERY_CREDENTIALS_ENCRYPTION_KEY: "ab".repeat(32) });
for (const k of ["SHOPIFY_STORE_DOMAIN", "CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"]) delete process.env[k];
// Nothing outside this computer may be called.
const realFetch = globalThis.fetch;
const outside = [];
globalThis.fetch = (url, options) => {
  if (!String(url?.url || url).startsWith("http://127.0.0.1")) {
    outside.push(String(url?.url || url));
    return Promise.reject(new Error("External requests are disabled in this check."));
  }
  return realFetch(url, options);
};

const replica = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
await mongoose.connect(replica.getUri("external_browser_only"));
const { app } = await import("../server/src/app.js");
const { seed } = await import("../server/src/seed.js");
const { migrate } = await import("../server/src/migrate.js");
const { PlatformSetting } = await import("../server/src/platform/models.js");
const { Order, OrderSource, Wilaya } = await import("../server/src/models/index.js");
const { DeliveryAgency, DeliveryRate } = await import("../server/src/models/delivery.js");
const { runUnscoped, withOrganization } = await import("../server/src/core/tenancy/context.js");
await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
await seed();
await migrate();
await PlatformSetting.updateOne({ _id: "platform" }, { $set: { publicSignupEnabled: true } }, { upsert: true });
const password = "external-browser-password", email = "owner@browser.test";
const setup = supertest.agent(app);
const must = (res) => (assert.ok(res.status < 300, JSON.stringify(res.body)), res.body);
must(await setup.post("/api/auth/signup").send({ name: "Browser Owner", email, password }));
const organization = must(await setup.post("/api/organizations").send({ name: "Sample Organization", businessModel: "ecommerce", brandName: "Sample" }));
const brandCode = "SAMPLE";
for (const item of [
  { name: "Annual Subscription", productType: "SUBSCRIPTION", price: 2500, subscription: { durationDays: 365 } },
  { name: "QR Activation Card", productType: "PHYSICAL", price: 2500 },
  { name: "Desk Lamp", productType: "PHYSICAL", price: 5000 },
]) must(await setup.post("/api/org/catalog").send({ brandCode, ...item }));
await withOrganization(organization._id, async () => {
  if (!(await OrderSource.exists({ isDefault: true }))) await OrderSource.create({ name: "Website", isDefault: true });
  const { deliveryAgencyFor } = await import("../server/src/services/intake/intakePricing.js");
  const agency = (await deliveryAgencyFor(brandCode)) || (await DeliveryAgency.create({ name: "Courier", code: "COURIER-B", businesses: [brandCode], integrationType: "MANUAL", apiProvider: "MANUAL", active: true }));
  await DeliveryRate.deleteMany({ agencyId: agency._id });
  const wilaya = await Wilaya.findOne({ agencyId: "16" });
  await DeliveryRate.create({ agencyId: agency._id, wilayaId: wilaya._id, homePrice: 600, deskPrice: 400 });
});

const server = await new Promise((resolve) => {
  const s = app.listen(PORT, "127.0.0.1", () => resolve(s));
});
const browser = await chromium.launch({ headless: true, ...(process.platform === "win32" ? { channel: "msedge" } : {}) });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ["clipboard-read", "clipboard-write"] });
const page = await context.newPage();
const errors = [], failed = [];
page.setDefaultTimeout(12000);
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("response", (r) => r.status() >= 400 && failed.push(`${r.status()} ${r.request().method()} ${r.url()}`));
const output = path.resolve(".local/qa/external-landing");
const site = await mkdtemp(path.join(os.tmpdir(), "erp-external-site-"));
await mkdir(output, { recursive: true });

const shot = async (name) => {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(output, `${name}.png`), fullPage: true });
};
const button = (name, scope = page) => scope.getByRole("button", { name, exact: true });
const tab = (group, name) => page.getByRole("group", { name: group }).getByRole("button", { name });
// Windows turns line ends of copied text into CRLF.
const clipboard = async () => (await page.evaluate(() => navigator.clipboard.readText())).replaceAll("\r\n", "\n");
const fits = async (what) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${what} must not scroll sideways`);
const goto = async (route) => {
  await page.goto(ORIGIN + route);
  await page.locator("h1").first().waitFor();
};
let secret;
// The sample website's server: a separate process that only knows the three
// environment variables and the generated client.
async function website(code) {
  const file = path.join(site, `call-${Math.random().toString(36).slice(2)}.mjs`);
  await writeFile(file, `import { callErp } from "./logixErp.mjs";\n${code}`);
  const { stdout } = await promisify(execFile)(process.execPath, [file], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...secret }, timeout: 20000 });
  return JSON.parse(stdout);
}

try {
  await goto("/");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await button("Sign in").click();
  await page.locator(".sidebar").waitFor();

  // The internal flow is one click further and otherwise unchanged.
  await goto("/marketing/landing-pages");
  await button("Create new").click();
  await page.getByRole("heading", { name: "External landing page" }).waitFor();
  await shot("01-choose-type");
  await button("Create internally").click();
  await page.getByLabel("Page name").fill("Internal lamp page");
  await button("Create page").click();
  await page.getByRole("heading", { name: /Internal lamp page/ }).waitFor();
  await expect(tab("Editor sections", "Sections")).toBeVisible();

  // Step 1: mistakes are explained, the draft survives leaving.
  await goto("/marketing/landing-pages");
  await button("Create new").click();
  await button("Connect externally").click();
  await page.getByRole("heading", { name: "Connect an external page" }).waitFor();
  await page.getByLabel("Landing page name").fill("Annual offer");
  await button("Continue").click();
  await expect(page.getByText("Enter a full address such as")).toBeVisible();
  await goto("/marketing/landing-pages/connect");
  await expect(page.getByLabel("Landing page name")).toHaveValue("Annual offer");
  await page.getByLabel("Website address").fill("https://sample.example.test/lp/annual");
  await page.getByRole("radio", { name: /Mixed products/ }).check();
  await shot("02-general");
  await button("Continue").click();

  // Step 2: several products, automatic saving, leaving and resuming.
  await page.getByRole("heading", { name: "Products and services" }).waitFor();
  await button("Continue").click();
  await expect(page.getByText("Select at least one product.")).toBeVisible();
  for (const name of ["Annual Subscription", "QR Activation Card"]) {
    await page.getByLabel("Search the catalog").fill(name.slice(0, 6));
    await page.locator(".xl-results").getByRole("button", { name }).click();
    if (name === "Annual Subscription") {
      const delivery = page.getByLabel("Subscription delivery for Annual Subscription");
      await expect(delivery).toHaveValue("catalog");
      const shipping = page.getByLabel("Ship the products of this page");
      await expect(shipping).toHaveCount(0);
      await delivery.selectOption("ship");
      await expect(shipping).toBeChecked();
      await expect(page.locator("summary", { hasText: "Checkout form" })).toContainText("Wilaya, Commune");
      await delivery.selectOption("digital");
      await expect(shipping).toHaveCount(0);
    }
  }
  await expect(page.getByText("annual-subscription", { exact: true })).toBeVisible();
  await page.getByRole("radio", { name: /Hybrid/ }).check();
  await page.getByLabel("Page price of QR Activation Card").fill("2400");
  await expect(page.getByText("Draft saved")).toBeVisible();
  await goto("/marketing/landing-pages");
  await expect(page.getByRole("row", { name: /Annual offer/ })).toContainText("Draft");
  await page.getByRole("link", { name: "Annual offer" }).click();
  await expect(page.getByLabel("Page price of QR Activation Card")).toHaveValue("2400");
  await expect(page.getByLabel("Subscription delivery for Annual Subscription")).toHaveValue("digital");
  await expect(page.getByRole("radio", { name: /Hybrid/ })).toBeChecked();
  await page.locator("summary", { hasText: "Wilayas and page fees" }).click();
  await page.getByLabel("Add a page fee").selectOption("16");
  await page.getByLabel("Home delivery fee").fill("350");
  await page.locator("summary", { hasText: "Checkout form" }).click();
  await page.getByLabel("Name of the new field").fill("Activity");
  await button("Add field").click();
  await shot("03-products");
  await page.getByRole("button", { name: "Options of QR Activation Card" }).click();
  await shot("03b-product-options");
  await page.setViewportSize({ width: 390, height: 844 });
  await fits("Step 2 on a phone");
  await shot("03-products-mobile");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await button("Continue").click();

  // Step 3 is optional.
  await page.getByRole("heading", { name: "Meta Pixel and Conversions API" }).waitFor();
  await shot("04-meta");
  await button("Skip and continue").click();

  // Step 4: connection, secret shown once.
  await page.getByRole("heading", { name: "Connection details" }).waitFor();
  await button("Generate secret").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("This is the only time the secret is shown.").waitFor();
  await shot("05-secret");
  await button("Copy variables", dialog).click();
  await expect.poll(clipboard).toContain("LOGIX_ERP_PAGE_SECRET=lpk_");
  secret = Object.fromEntries((await clipboard()).split("\n").map((line) => line.split(/=(.*)/s).slice(0, 2)));
  assert.equal(secret.LOGIX_ERP_URL, ORIGIN);
  await button("I have saved it").click();
  assert.ok(!(await page.content()).includes(secret.LOGIX_ERP_PAGE_SECRET), "the secret is not shown again");
  await button("Test connection").click();
  await expect(page.getByText("The API answers and the secret is valid")).toBeVisible();
  await button("Copy configuration").click();
  await expect.poll(clipboard).toContain('"annual-subscription"');
  assert.ok(!(await clipboard()).includes("lpk_"));
  await shot("06-connection");

  // API endpoints, generated for this page.
  await tab("Integration Center", "API endpoints").click();
  await page.getByRole("navigation", { name: "Endpoints" }).getByRole("button", { name: /Create a cash-on-delivery order/ }).click();
  await expect(page.getByText(`${ORIGIN}/api/intake/v1/orders`, { exact: true })).toBeVisible();
  await shot("07-endpoints");
  await page.getByRole("navigation", { name: "Endpoints" }).getByRole("button", { name: /Calculate the checkout/ }).click();
  await button("cURL").click();
  await button("Copy example").click();
  await expect.poll(clipboard).toContain("openssl");
  await button("Test endpoint").click();
  await expect(page.getByText(/Test result: 200/)).toBeVisible();
  await button("Copy all documentation").click();
  await expect.poll(clipboard).toContain("/orders/sync");
  const [exported] = await Promise.all([page.waitForEvent("download"), page.getByLabel("Download").click().then(() => page.getByRole("button", { name: "Postman collection" }).click())]);
  assert.match(exported.suggestedFilename(), /postman/);

  // AI prompt: copied as it is, edited, kept when the configuration changes.
  await tab("Integration Center", "AI integration prompt").click();
  await button("Copy prompt").click();
  await expect.poll(clipboard).toContain("logixErp.js");
  const prompt = await clipboard();
  assert.ok(prompt.includes("QR Activation Card") && prompt.includes("activity") && !prompt.includes("lpk_"));
  await writeFile(path.join(site, "logixErp.mjs"), /```js\n(\/\/ logixErp\.js[\s\S]*?)\n```/.exec(prompt)[1]);
  await shot("08-prompt");
  await page.getByLabel("Website technology").selectOption("NEXTJS");
  await page.getByLabel("Your own instructions (optional)").fill("Preserve the existing design.");
  await button("Apply and regenerate").click();
  await expect(page.getByLabel("Integration prompt")).toHaveValue(/Next\.js[\s\S]*Preserve the existing design/);
  await page.getByLabel("Integration prompt").fill("My adapted prompt");
  await expect(page.getByText(/17 characters · Unsaved changes/)).toBeVisible();
  await button("Save custom prompt").click();
  await expect(page.getByText(/Your version, saved/)).toBeVisible();

  // ERP self-tests, then real requests of the sample website.
  await tab("Integration Center", "Testing and logs").click();
  await button("Run all tests").click();
  await expect(page.getByText("Passed", { exact: true })).toHaveCount(9, { timeout: 15000 });
  assert.equal(await page.getByText("Failed", { exact: true }).count(), 0);
  const health = await website(`console.log(JSON.stringify(await callErp("GET", "/health")));`);
  assert.deepEqual([health.status, health.data.live], [200, false]);
  const order = `{ items: [{ key: "qr-activation-card", quantity: 1 }], customer: { name: "Test Customer", phone: "0550000000" }, shipping: { wilayaCode: "16", commune: "Alger Centre", method: "home" }, fields: { activity: "Café" }, expected: { total: 2750 } }`;
  const early = await website(`console.log(JSON.stringify(await callErp("POST", "/orders", { body: ${order}, idempotencyKey: crypto.randomUUID() }).catch((e) => ({ status: e.status, code: e.code || e.data?.code }))));`);
  assert.equal(early.status ?? 403, 403);
  const simulated = await website(`console.log(JSON.stringify(await callErp("POST", "/test/orders", { body: { type: "ORDER", ...${order} }, idempotencyKey: crypto.randomUUID() })));`);
  assert.equal(simulated.data.total, 2750);
  assert.equal(await runUnscoped(() => Order.countDocuments()), 0, "tests create no order");
  await button("Refresh").click();
  await expect(page.getByRole("cell", { name: "Website request" }).first()).toBeVisible();
  await shot("09-testing");
  await button("Go to the page overview").click();

  // Activation, then a cash-on-delivery order and a verified online payment.
  await expect(page.getByText("Every required step is done.")).toBeVisible();
  await button("Activate").click();
  await expect(page.getByText("Active", { exact: true })).toBeVisible();
  const cod = await website(`console.log(JSON.stringify(await callErp("POST", "/orders", { body: ${order}, idempotencyKey: crypto.randomUUID() })));`);
  assert.equal(cod.status, 201);
  const paid = await website(`console.log(JSON.stringify(await callErp("POST", "/orders/sync", { body: { externalOrderId: "WEB-1", items: [{ key: "annual-subscription", quantity: 1 }], customer: { name: "Paid Customer", phone: "0660000000" }, fields: { activity: "Sport" }, payment: { status: "PAID", amount: 2500 } } })));`);
  assert.equal(paid.data.orderStatus, "CONFIRMED");
  await website(`console.log(JSON.stringify(await callErp("POST", "/events", { body: { events: [{ name: "PageView", newSession: true }], userAgent: "Mozilla/5.0" } })));`);
  await page.reload();
  await page.locator(".metric").first().waitFor();
  await shot("10-overview");
  await tab("External page sections", "Performance").click();
  await expect(page.getByRole("cell", { name: "Paid online" })).toBeVisible();
  await expect(page.getByRole("cell", { name: cod.data.reference })).toBeVisible();
  await shot("11-performance");

  // Editing afterwards flags the saved prompt without replacing it.
  await tab("External page sections", "Products and shipping").click();
  await page.getByLabel("Page price of QR Activation Card").fill("2300");
  await shot("12-commerce");
  await button("Save").click();
  await expect(page.getByText("Page saved.")).toBeVisible();
  await tab("External page sections", "Integrations").click();
  await page.getByRole("heading", { name: "Order routing" }).waitFor();
  // Meta added after the setup. The connection is saved, never contacted.
  await page.getByRole("radio", { name: /Configure a new connection/ }).check();
  await page.getByLabel("Connection name").fill("Sample pixel");
  await page.getByLabel("Pixel or dataset ID").fill("123456789012345");
  await page.getByLabel("Conversions API access token").fill("sample-token-for-the-browser-check");
  await button("Save connection").click();
  await expect(page.getByText("Conversions API on")).toBeVisible();
  await page.getByRole("radio", { name: /Hybrid/ }).check();
  await page.getByLabel("Page view is sent by").selectOption("EXTERNAL");
  await shot("15-meta-connected");
  await button("Save").click();
  await expect(page.getByLabel("Page view is sent by")).toHaveValue("EXTERNAL");
  await expect(button("Save")).toHaveCount(0);
  const tracking = await website(`console.log(JSON.stringify(await callErp("GET", "/tracking/config")));`);
  assert.equal(tracking.status, 200);
  assert.ok(JSON.stringify(tracking.data).includes("123456789012345") && !JSON.stringify(tracking.data).includes("sample-token"));
  await tab("External page sections", "Settings").click();
  await expect(page.getByLabel("Website address")).toHaveValue("https://sample.example.test/lp/annual");
  await tab("External page sections", "Integration Center").click();
  await tab("Integration Center", "AI integration prompt").click();
  await expect(page.getByText("Your saved prompt may be outdated")).toBeVisible();
  await expect(page.getByLabel("Integration prompt")).toHaveValue("My adapted prompt");

  // Pause and resume.
  await button("Pause orders").click();
  await button("Pause orders", page.getByRole("dialog")).click();
  await expect(page.getByText("Paused", { exact: true })).toBeVisible();
  await button("Resume orders").click();
  await expect(page.getByText("Active", { exact: true })).toBeVisible();

  // Phones, list, filters, and the orders in their usual screens.
  await page.setViewportSize({ width: 390, height: 844 });
  for (const name of ["Connection", "API endpoints", "AI integration prompt", "Testing and logs"]) {
    await tab("Integration Center", name).click();
    await page.waitForTimeout(500);
    await fits(`${name} on a phone`);
  }
  await shot("13-testing-mobile");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await goto("/marketing/landing-pages");
  await expect(page.getByRole("row", { name: /Internal lamp page/ })).toContainText("Internal");
  await page.getByLabel("Page type").selectOption("EXTERNAL");
  await expect(page.getByRole("row", { name: /Internal lamp page/ })).toHaveCount(0);
  await expect(page.getByRole("row", { name: /Annual offer/ })).toContainText("Active");
  await shot("14-list");
  await goto("/marketing/performance");
  await expect(page.getByRole("row", { name: /Annual offer/ })).toBeVisible();
  await goto("/commercial/orders-auto");
  await expect(page.getByText("Test Customer").first()).toBeVisible();
  assert.equal(await page.getByText("Paid Customer").count(), 0, "a paid order is not waiting for a phone call");

  assert.deepEqual(errors, []);
  assert.deepEqual(failed.filter((f) => !f.includes("/api/auth/me") && !f.includes("/api/auth/session")), []);
  assert.deepEqual(outside, [], "no outside service was called");
  console.log("External landing browser check passed: type choice, unchanged internal creation, four-step wizard with resume, secret shown once, endpoints, exports, prompt, self-tests, sample website requests, activation, orders, performance, pause, phone layout.");
} catch (error) {
  await page.screenshot({ path: path.join(output, "failure.png"), fullPage: true }).catch(() => {});
  console.error("Browser errors:", errors, "\nFailed requests:", failed, "\nAddress:", page.url());
  throw error;
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  await replica.stop();
  await rm(site, { recursive: true, force: true });
}
