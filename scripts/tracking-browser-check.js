import { chromium, expect } from "@playwright/test";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import sharp from "sharp";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { mock } from "node:test";
import { fakeCloudinary } from "../server/test/fixtures/cloudinary.js";
process.env.NODE_ENV = "test";
process.env.CLIENT_URL = "http://127.0.0.1:4023";
const media = await mkdtemp(path.join(os.tmpdir(), "crm-tracking-browser-"));
process.env.MEDIA_STORAGE_DIR = media;
fakeCloudinary(mock);
const replica = await MongoMemoryReplSet.create({
  replSet: { count: 1, storageEngine: "wiredTiger" },
});
await mongoose.connect(replica.getUri("tracking_browser_only"));
const { app } = await import("../server/src/app.js");
const { User } = await import("../server/src/models/security.js");
const { Order, LogixProduct, OrderSource, Wilaya, Shipment } =
  await import("../server/src/models/index.js");
const { DeliveryAgency, DeliveryRate } =
  await import("../server/src/models/delivery.js");
const { TrackingIssue, TrackingSetting } =
  await import("../server/src/models/tracking.js");
const { migrateTracking } =
  await import("../server/src/services/trackingMigration.js");
const { P } = await import("../shared/permissions.js");
await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
await migrateTracking();
await LogixProduct.create({ name: "20cm Plaque", price: 3500 });
await OrderSource.create({ name: "Messages", isDefault: true });
const wilaya = await Wilaya.create({
  name: "Alger",
  agencyId: "16",
  homeShippingPrice: 500,
  deskShippingPrice: 300,
});
const agency = await DeliveryAgency.create({
  code: "BROWSER_MANUAL",
  name: "Local delivery",
  integrationType: "MANUAL",
  apiProvider: "MANUAL",
  businesses: ["LOGIX"],
  capabilities: { createShipment: true },
});
await DeliveryRate.create({
  agencyId: agency._id,
  wilayaId: wilaya._id,
  homePrice: 500,
  deskPrice: 300,
});
const password = "tracking-browser-password",
  passwordHash = await bcrypt.hash(password, 4);
const reportPermissions = [
  P.tracking.view,
  P["tracking.issue"].view,
  P["tracking.issue"].create,
  P["tracking.issue"].resolve,
];
for (const [name, role, operationalRoles, permissions] of [
  ["admin", "SUPER_ADMIN", [], []],
  [
    "sales",
    "EMPLOYEE",
    ["SALES_CONFIRMATION"],
    [
      ...reportPermissions,
      P.orders.create,
      P.orders.viewOwn,
      P.orders.updateOwn,
    ],
  ],
  [
    "designer",
    "EMPLOYEE",
    ["DESIGNER"],
    [
      ...reportPermissions,
      P.tracking.moveToProduction,
      P.tracking.moveToPreparing,
      P.tracking.bulkUpdate,
      P["tracking.contacts"].view,
    ],
  ],
  [
    "production",
    "EMPLOYEE",
    ["PRODUCTION"],
    [
      ...reportPermissions,
      P.tracking.markReady,
      P.tracking.revertReady,
      P.tracking.bulkUpdate,
    ],
  ],
])
  await User.create({
    name,
    email: `${name}@tracking.test`,
    role,
    operationalRoles,
    permissions,
    businessAccess: ["LOGIX"],
    whatsappPhone: "+213770987654",
    passwordHash,
  });
const server = await new Promise((resolve) => {
  const s = app.listen(4023, "127.0.0.1", () => resolve(s));
});
const browser = await chromium.launch({
  headless: true,
  ...(process.platform === "win32" ? { channel: "msedge" } : {}),
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
});
const page = await context.newPage(),
  errors = [],
  failedRequests = [],
  courierCalls = [];
page.setDefaultTimeout(15000);
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text());
});
page.on("response", (r) => {
  if (r.status() >= 400) failedRequests.push(`${r.status()} ${r.url()}`);
});
page.on("request", (r) => {
  if (/\/shipment\/(ready|refresh)|\/pret|\/add_colis/.test(r.url()))
    courierCalls.push(r.url());
});
const output = path.resolve(".local/qa/tracking");
await mkdir(output, { recursive: true });
async function goto(route) {
  await page.goto("http://127.0.0.1:4023" + route);
  await page.locator("h1").waitFor();
  await page.getByText("Loading workspace data…").waitFor({ state: "hidden" });
}
async function login(name) {
  await context.clearCookies();
  await goto("/tracking");
  await page.getByLabel("Email", { exact: true }).fill(`${name}@tracking.test`);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("heading", { name: "الطلبات", exact: true }).waitFor();
  await page.getByText("Loading workspace data…").waitFor({ state: "hidden" });
}
try {
  await login("sales");
  await page.locator(".tracking-filter-details > summary").click();
  await expect(page.getByLabel("دورة حياة الطلب", { exact: true })).toHaveValue(
    "ACTIVE",
  );
  await expect(page.getByLabel("الترتيب", { exact: true })).toHaveValue(
    "issuesFirst",
  );
  await page.getByRole("link", { name: "Production", exact: true }).waitFor();
  await goto("/orders/new");
  await page.getByLabel("Customer name *").fill("Browser Tracking Customer");
  await page.getByLabel("Primary phone *").fill("0550123456");
  await page.getByRole("checkbox", { name: "Logix", exact: true }).check();
  await page
    .getByLabel("Delivery agency *", { exact: true })
    .selectOption({ label: "Local delivery" });
  await page.getByLabel("Wilaya *").selectOption({ label: "Alger" });
  await page.getByLabel("Commune *").fill("Alger Centre");
  await page.getByLabel("Address *").fill("12 Test Avenue");
  await page.getByText("Specifications (optional)", { exact: true }).click();
  await page
    .getByLabel("Specifications", { exact: true })
    .fill("Blue 20cm, engraved name");
  const image = await sharp({
    create: { width: 80, height: 80, channels: 3, background: "#dceefa" },
  })
    .png()
    .toBuffer();
  await page.getByText("Reference images (optional)", { exact: true }).click();
  await page.getByLabel("Order images", { exact: true }).setInputFiles({
    name: "design.png",
    mimeType: "image/png",
    buffer: image,
  });
  await page.getByRole("button", { name: "Create order", exact: true }).click();
  await page.waitForURL(/\/orders\/[a-f0-9]{24}$/);
  const saved = await Order.findOne({
    "customer.name": "Browser Tracking Customer",
  });
  assert.equal(saved.images.length, 1);
  assert.equal(saved.status, "NEW");
  assert.equal(saved.tracking.stage, "PREPARING");
  await goto("/tracking");
  const row = page.getByRole("article", {
    name: saved.orderNumber,
    exact: true,
  });
  await row.waitFor();
  await expect(row.locator(".tracking-stage-current")).toHaveText("قيد التحضير");
  await expect(row.locator("button.tracking-stage-current")).toHaveCount(0);
  await login("designer");
  await goto(`/orders/${saved._id}?tab=finance`);
  await expect(page.getByRole("heading", { name: "Access has not been assigned" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Orders", exact: true })).toHaveCount(0);
  await page.keyboard.press("Control+k");
  const command = page.getByRole("dialog", { name: "Search workspace" });
  await command.getByRole("searchbox").fill(saved.orderNumber);
  await expect(command.getByText("No matching records in this business context.")).toBeVisible();
  await page.keyboard.press("Escape");
  await goto("/operations/design");
  await expect(row).toBeVisible();
  await goto("/tracking");
  await page.getByLabel("تصفية الطلبات").click();
  await expect(
    page.getByLabel("مرحلة الإنتاج", { exact: true }),
  ).toHaveValue("PREPARING");
  const chips = page.getByRole("group", { name: "فلاتر سريعة", exact: true });
  await chips.getByRole("button", { name: /^4 أيام فأكثر/ }).click();
  await expect(
    chips.getByRole("button", { name: /^4 أيام فأكثر/ }),
  ).toHaveAttribute("aria-pressed", "true");
  await page
    .getByRole("heading", { name: "لا توجد طلبات في هذه القائمة", exact: true })
    .waitFor();
  await chips.getByRole("button", { name: /^جديد/ }).click();
  await row.waitFor(); // New OR >= 4 Days, not an impossible age intersection.
  await page
    .getByRole("button", { name: "مسح الفلاتر", exact: true })
    .click();
  await expect(
    page.getByLabel("مرحلة الإنتاج", { exact: true }),
  ).toHaveValue("");
  await page
    .getByRole("button", { name: "عرضي الافتراضي", exact: true })
    .click();
  await expect(
    page.getByLabel("مرحلة الإنتاج", { exact: true }),
  ).toHaveValue("PREPARING");
  await expect(chips.locator('[aria-pressed="true"]')).toHaveCount(0);
  await expect(row.getByRole("button", { name: /كمهم/ })).toHaveCount(
    0,
  );
  const moveToProduction = "نقل طلب Browser Tracking Customer إلى قيد الإنتاج";
  await page.getByLabel("تصفية الطلبات").click();
  await page
    .getByRole("button", { name: moveToProduction, exact: true })
    .click();
  await page
    .getByRole("status")
    .filter({ hasText: "تم النقل إلى قيد الإنتاج" })
    .waitFor();
  await page.getByLabel("تصفية الطلبات").click();
  await page
    .getByLabel("مرحلة الإنتاج", { exact: true })
    .selectOption("AT_PRODUCTION");
  await page.getByLabel("تصفية الطلبات").click();
  const actionsMenu = page.getByRole("region", { name: `إجراءات الطلب ${saved.orderNumber}` });
  await row.getByLabel(`إجراءات إضافية للطلب ${saved.orderNumber}`).click();
  await actionsMenu.getByRole("button", { name: "نقل إلى قيد التحضير", exact: true }).click();
  await page.getByLabel("تصفية الطلبات").click();
  await page
    .getByLabel("مرحلة الإنتاج", { exact: true })
    .selectOption("PREPARING");
  await page.getByLabel("تصفية الطلبات").click();
  await page
    .getByRole("button", { name: moveToProduction, exact: true })
    .waitFor();
  await row.getByRole("button", { name: "إبلاغ عن مشكلة", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("نوع المشكلة", { exact: true })
    .selectOption({ label: "Other" });
  assert.equal(await dialog.getByRole("radio").count(), 3);
  await dialog.getByLabel("معلومات", { exact: true }).check();
  await dialog.getByRole("button", { name: "إرسال", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await row.getByRole("button", { name: /1 بلاغ مفتوح/ }).click();
  await dialog.getByText(/أبلغ عنه designer/).waitFor();
  await expect(
    dialog.getByRole("link", { name: "التواصل مع مُقدّم البلاغ" }),
  ).toHaveAttribute("href", "https://wa.me/213770987654");
  const imageFile = { name: "attachment.png", mimeType: "image/png", buffer: image };
  await dialog.getByText("المرفقات (0)", { exact: true }).click();
  await dialog.getByLabel("Add image", { exact: true }).setInputFiles(imageFile);
  await dialog.getByRole("button", { name: "Upload image", exact: true }).click();
  await dialog.getByText("المرفقات (1)", { exact: true }).waitFor();
  const firstAttachment = (await TrackingIssue.findOne({ orderId: saved._id })).attachments[0].public_id;
  await dialog.getByLabel("Replace image 1", { exact: true }).setInputFiles(imageFile);
  await dialog.getByRole("button", { name: "Replace image", exact: true }).click();
  await expect.poll(async () => (await TrackingIssue.findOne({ orderId: saved._id })).attachments[0].public_id).not.toBe(firstAttachment);
  await expect(dialog.getByRole("button", { name: "Replace image", exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Remove image 1", exact: true }).click();
  await dialog.getByText("المرفقات (0)", { exact: true }).waitFor();
  assert.equal((await Order.findById(saved._id)).tracking.stage, "PREPARING");
  await dialog.getByRole("button", { name: "تحديد كمحلول", exact: true }).click();
  await dialog.getByText(/تم الحل بواسطة designer/).waitFor();
  assert.equal(await dialog.getByRole("textbox").count(), 0);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await row.getByRole("checkbox", { name: `تحديد ${saved.orderNumber}` }).check();
  await page.getByRole("button", { name: "نقل المحدد إلى الإنتاج", exact: true }).click();
  await expect.poll(async () => (await Order.findById(saved._id)).tracking.stage).toBe("AT_PRODUCTION");

  await login("production");
  await page.getByLabel("تصفية الطلبات").click();
  await expect(
    page.getByLabel("مرحلة الإنتاج", { exact: true }),
  ).toHaveValue("AT_PRODUCTION");
  await row.waitFor();
  await chips.getByRole("button", { name: /^جديد/ }).click();
  await chips.getByRole("button", { name: /^دون مشكلات/ }).click();
  await page.getByLabel("تصفية الطلبات").click();
  await row.waitFor();
  await expect(row.locator("button.tracking-stage-current")).toHaveCount(0);
  await expect(row.getByRole("checkbox", { name: `تحديد ${saved.orderNumber}` })).toBeDisabled();
  await expect.poll(async () => (await Order.findById(saved._id)).tracking.stage).toBe("AT_PRODUCTION");

  await page.screenshot({
    path: path.join(output, "desktop.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await row.waitFor();
  await expect
    .poll(
      async () =>
        (await page.locator(".sidebar").boundingBox()).x +
        (await page.locator(".sidebar").boundingBox()).width,
    )
    .toBeLessThanOrEqual(0);
  await page.screenshot({
    path: path.join(output, "mobile.png"),
    fullPage: true,
  });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
    "Tracking must not overflow mobile viewport",
  );
  await row.getByLabel(`إجراءات إضافية للطلب ${saved.orderNumber}`).click();
  await expect(actionsMenu.getByRole("button", { name: /إلى قيد التحضير/ })).toHaveCount(0);
  await expect(
    actionsMenu.getByText("Contact permission required").first(),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await login("admin");
  await row
    .getByRole("button", {
      name: `تمييز ${saved.orderNumber} كمهم`,
      exact: true,
    })
    .click();
  await expect(
    row.getByRole("button", {
      name: `إلغاء تمييز ${saved.orderNumber} كمهم`,
      exact: true,
    }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.getByLabel("تصفية الطلبات").click();
  await chips.getByRole("button", { name: /^مهم/ }).click();
  await page.getByLabel("تصفية الطلبات").click();
  await row.waitFor();
  await row
    .getByRole("button", {
      name: `إلغاء تمييز ${saved.orderNumber} كمهم`,
      exact: true,
    })
    .click();
  await page
    .getByRole("heading", { name: "لا توجد طلبات في هذه القائمة", exact: true })
    .waitFor();
  await page.getByLabel("تصفية الطلبات").click();
  await page
    .getByRole("button", { name: "عرضي الافتراضي", exact: true })
    .click();
  await page
    .getByLabel("مرحلة الإنتاج", { exact: true })
    .selectOption("PREPARING");
  await page.getByLabel("Account menu").click();
  await page.getByRole("link", { name: "My Profile", exact: true }).click();
  await page
    .getByRole("heading", { name: "My profile", exact: true })
    .waitFor();
  await goto("/tracking");
  await expect(
    page.getByLabel("مرحلة الإنتاج", { exact: true }),
  ).toHaveValue("");
  await row.waitFor();
  await goto("/settings/tracking");

  await page
    .getByRole("heading", { name: "Tracking settings", exact: true })
    .waitFor();
  await page
    .getByRole("button", { name: "Create issue type", exact: true })
    .click();
  await dialog.getByLabel("Label", { exact: true }).fill("Artwork correction");
  await dialog.getByLabel("Blocks production until resolved").check();
  await dialog
    .getByRole("button", { name: "Save issue type", exact: true })
    .click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByText("Artwork correction", { exact: true }).waitFor();
  await page
    .getByLabel("Require WhatsApp on registration and profile completion")
    .check();
  await page
    .getByRole("button", { name: "Save tracking settings", exact: true })
    .click();
  await expect
    .poll(
      async () => (await TrackingSetting.findById("tracking")).requireWhatsApp,
    )
    .toBe(true);
  await goto("/settings/profile");
  await page
    .getByRole("button", { name: "Save profile", exact: true })
    .waitFor();
  assert.equal((await TrackingIssue.findOne()).status, "RESOLVED");
  assert.equal((await Order.findById(saved._id)).status, "NEW");
  assert.equal(await Shipment.countDocuments(), 0);
  assert.deepEqual(courierCalls, []);
  await goto(`/orders/${saved._id}`);
  const firstOrderImage = (await Order.findById(saved._id)).images[0].public_id;
  await page.getByLabel("Replace image 1", { exact: true }).setInputFiles(imageFile);
  await page.getByRole("button", { name: "Replace image", exact: true }).click();
  await expect.poll(async () => (await Order.findById(saved._id)).images[0].public_id).not.toBe(firstOrderImage);
  await expect(page.getByRole("button", { name: "Replace image", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Remove image 1", exact: true }).click();
  await expect(page.getByLabel("Replace image 1", { exact: true })).toHaveCount(0);
  await page.getByLabel("Add image", { exact: true }).setInputFiles(imageFile);
  await page.getByRole("button", { name: "Upload image", exact: true }).click();
  await page.getByLabel("Replace image 1", { exact: true }).waitFor();
  await expect.poll(async () => page.getByAltText("Reference image 1", { exact: true }).evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
  await page.screenshot({ path: path.join(output, "cloudinary-order.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => (await page.locator(".sidebar").boundingBox()).x + (await page.locator(".sidebar").boundingBox()).width).toBeLessThanOrEqual(0);
  await page.screenshot({ path: path.join(output, "cloudinary-order-mobile.png"), fullPage: true });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "Order media controls must fit mobile viewport");
  assert.deepEqual(errors, []);
  assert.deepEqual(failedRequests, []);
  console.log(
    "Tracking browser passed: Cloudinary order/report upload, preview, replacement and removal; sales creation; Designer toggle; reports/resolve; bulk design handoff and manual-courier readiness restrictions; role visibility; desktop/mobile; settings/profile; no console/API errors or courier requests.",
  );
  console.log(`Screenshots: ${output}`);
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  await replica.stop();
  if (media.startsWith(path.join(os.tmpdir(), "crm-tracking-browser-")))
    await rm(media, { recursive: true, force: true });
}
