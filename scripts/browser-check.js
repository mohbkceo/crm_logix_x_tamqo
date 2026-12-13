import { chromium, expect } from "@playwright/test";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose from "mongoose";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import * as XLSX from "xlsx";
process.env.NODE_ENV = "test";
process.env.CLIENT_URL = "http://127.0.0.1:4019";
process.env.BOOTSTRAP_SUPER_ADMIN_NAME = "Browser Test Admin";
process.env.BOOTSTRAP_SUPER_ADMIN_EMAIL = "browser-admin@example.test";
process.env.BOOTSTRAP_SUPER_ADMIN_PASSWORD = "browser-test-password";
process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY =
  "62872aa67a9089f1a034a87c56fd5db94ab6e16a7fe2a2db3ac206b2860344ad";
const replica = await MongoMemoryReplSet.create({
  replSet: { count: 1, storageEngine: "wiredTiger" },
});
await mongoose.connect(replica.getUri("browser_check"));
const { seed } = await import("../server/src/seed.js");
await seed();
const { TamqoPlan, LogixProduct, OrderSource, ExpenseCategory, Wilaya } =
  await import("../server/src/models/index.js");
await Promise.all([
  TamqoPlan.create({ name: "3 Months", price: 4000, durationDays: 90 }),
  LogixProduct.create({ name: "20cm Plaque", price: 3500 }),
  OrderSource.create({ name: "Messages", isDefault: true }),
  ExpenseCategory.create({ business: "TAMQO", name: "Software" }),
]);
const { migrate } = await import("../server/src/migrate.js");
await migrate();
const { DeliveryAgency, DeliveryRate } =
  await import("../server/src/models/delivery.js");
const browserAgency = await DeliveryAgency.findOne({ code: "ABEX" });
const browserWilaya = await Wilaya.findOne({ agencyId: "16" });
await DeliveryRate.updateOne(
  { agencyId: browserAgency._id, wilayaId: browserWilaya._id },
  { homePrice: 500, deskPrice: 300 },
);
const { app } = await import("../server/src/app.js");
const server = await new Promise((resolve) => {
  const s = app.listen(4019, "127.0.0.1", () => resolve(s));
});
const browser = await chromium.launch({
  headless: true,
  ...(process.platform === "win32" ? { channel: "msedge" } : {}),
});
const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } }),
  errors = [];
page.on("pageerror", (error) => errors.push(error.message));
page.setDefaultTimeout(15000);
const output = path.resolve(".local/qa");
await mkdir(output, { recursive: true });
async function goto(route) {
  await page.goto("http://127.0.0.1:4019" + route);
  await page.locator("h1").waitFor();
  await page.getByText("Loading workspace data…").waitFor({ state: "hidden" });
}
try {
  await page.goto("http://127.0.0.1:4019/");
  await page.getByLabel("Email").fill(process.env.BOOTSTRAP_SUPER_ADMIN_EMAIL);
  await page
    .getByLabel("Password")
    .fill(process.env.BOOTSTRAP_SUPER_ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("heading", { name: "Workspace overview" }).waitFor();
  for (const [route, heading] of [
    ["/settings/users", "Employees"],
    ["/settings/agencies", "Delivery agencies"],
    ["/settings/registration", "Registration security"],
    ["/settings/audit", "Audit log"],
    ["/settings/import-data", "Bring external orders into the workspace."],
    ["/team", "Employee performance"],
  ]) {
    await goto(route);
    await page.getByRole("heading", { name: heading, exact: true }).waitFor();
  }
  await goto("/settings/import-data");
  const importHeaders = [
    "Date",
    "Tracking",
    "ID",
    "Client",
    "Mobile1",
    "Mobile2",
    "adresse",
    "Wilaya",
    "Commune",
    "Produit",
    "Note",
    "Situation",
    "Commentaire",
    "Date Action",
    "Total",
    "Frais de livraison",
  ];
  const importValues = [
    "08/09/2026",
    "BROWSER-IMPORT-001",
    "BROWSER-EXT-001",
    "Browser Import Customer",
    "0550123456",
    "",
    "12 Import Street",
    "16 - Alger",
    "Alger Centre",
    "Genuinely ambiguous product",
    "",
    "En livraison",
    "",
    "08/09/2026",
    4000,
    500,
  ];
  const importSheet = XLSX.utils.aoa_to_sheet([
    importHeaders,
    importValues,
    importValues.map((value, index) =>
      index === 1
        ? "BROWSER-IMPORT-DELIVERED"
        : index === 11
          ? "Livrée"
          : value,
    ),
    importValues.map((value, index) =>
      index === 1
        ? "BROWSER-IMPORT-INVALID"
        : index === 3
          ? ""
          : index === 9
            ? "Plaque 20*20"
            : value,
    ),
  ]);
  const importBuffer = XLSX.write(
    { SheetNames: ["Orders"], Sheets: { Orders: importSheet } },
    { type: "buffer", bookType: "xlsx" },
  );
  const analyzed = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/imports/orders/preview") &&
      response.request().method() === "POST",
  );
  await page.locator('input[type="file"]').setInputFiles({
    name: "browser-import.xlsx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: importBuffer,
  });
  assert.equal((await analyzed).status(), 200);
  await page.getByRole("heading", { name: "Review rows" }).waitFor();
  const rowCheckboxes = page.locator('.row-select input[type="checkbox"]');
  assert.equal(await rowCheckboxes.count(), 3);
  const unresolvedCheckbox = rowCheckboxes.nth(0);
  assert.equal(await unresolvedCheckbox.isChecked(), true);
  assert.equal(await unresolvedCheckbox.isDisabled(), false);
  for (const index of [1, 2]) {
    assert.equal(await rowCheckboxes.nth(index).isChecked(), false);
    assert.equal(await rowCheckboxes.nth(index).isDisabled(), true);
  }
  await page
    .getByText("1 selected · 0 ready to import · 1 need resolution", {
      exact: true,
    })
    .first()
    .waitFor();
  await page.getByRole("button", { name: "Deselect all" }).click();
  assert.equal(await unresolvedCheckbox.isChecked(), false);
  await page.getByRole("button", { name: "Select all importable" }).click();
  assert.equal(await unresolvedCheckbox.isChecked(), true);
  assert.equal(await rowCheckboxes.nth(1).isChecked(), false);
  assert.equal(await rowCheckboxes.nth(2).isChecked(), false);
  await page
    .getByRole("button", { name: "Add catalog item", exact: true })
    .click();
  await page
    .getByText("1 selected · 1 ready to import · 0 need resolution", {
      exact: true,
    })
    .first()
    .waitFor();
  assert.equal(await unresolvedCheckbox.isChecked(), true);
  await goto("/");
  await page.getByRole("link", { name: /Awaiting confirmation/ }).waitFor();
  await page.screenshot({
    path: path.join(output, "overview-empty.png"),
    fullPage: true,
  });
  await goto("/orders/new");
  await page.getByLabel("Customer name *").fill("Browser QA Customer");
  await page.getByLabel("Primary phone *").fill("0550 12 34 56");
  await page.getByRole("checkbox", { name: "Tamqo", exact: true }).check();
  await page
    .getByLabel("Plan *", { exact: true })
    .selectOption({ label: "3 Months" });
  await page.getByRole("checkbox", { name: "Logix", exact: true }).check();
  await page.getByLabel("Quantity *", { exact: true }).nth(1).fill("2");
  await page.getByLabel("Delivery agency *").selectOption({ label: "ABEX" });
  await page.getByLabel("Wilaya *").selectOption({ label: "Alger" });
  await page
    .getByRole("textbox", { name: "Commune *", exact: true })
    .fill("Alger Centre");
  await page.getByLabel("Address *").fill("12 Test Avenue");
  await page
    .getByLabel("Payment method", { exact: true })
    .selectOption("MIXED");
  await page.getByLabel("Amount paid online (DA)").fill("11000");
  assert.equal(
    await page.locator(".order-breakdown-total dd").innerText(),
    "11,500 DA",
  );
  assert.equal(
    await page.locator(".order-payment-totals dd").last().innerText(),
    "500 DA",
  );
  await page.screenshot({
    path: path.join(output, "partnership-form.png"),
    fullPage: true,
  });
  const saved = page.waitForResponse(
    (r) => r.url().endsWith("/api/orders") && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Create order", exact: true }).click();
  const order = await (await saved).json();
  assert.equal(order.businessType, "PARTNERSHIP");
  assert.equal(order.productRevenue, 11000);
  assert.equal(order.payment.amountToCollect, 500);
  await page.waitForURL("**/commercial/orders/" + order._id);
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await page.getByRole("button", { name: "Prepare", exact: true }).waitFor();
  await page.getByRole("button", { name: "Prepare", exact: true }).click();
  await page.getByText("Preparing", { exact: true }).first().waitFor();
  assert.equal(await page.getByRole("button", { name: "Mark ready to ship", exact: true }).count(), 0);
  // Readiness browser coverage exercises the actual verified courier write.
  // Here, persist the resulting courier transitions without external dispatch.
  const { transition } = await import("../server/src/services/orderService.js");
  for (const status of ["READY_TO_SHIP", "SHIPPED", "DELIVERED"])
    await transition(order._id, status, "courier");
  await goto("/orders/" + order._id + "?tab=activity");
  await page.getByText("SHIPPED → DELIVERED", { exact: true }).waitFor();
  await page.getByRole("group", { name: "Order workspace" }).getByRole("button", { name: "Finance", exact: true }).click();
  await page
    .getByRole("button", { name: "Record courier collection", exact: true })
    .click();
  await page.getByLabel("Total collected by courier (DA)").fill("500");
  await page
    .getByRole("button", { name: "Save collection", exact: true })
    .click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.screenshot({
    path: path.join(output, "order-details.png"),
    fullPage: true,
  });
  await goto("/tamqo");
  await goto("/intelligence/sales");
  await page.getByRole("button", { name: "Customers", exact: true }).click();
  await page.getByText("Browser QA Customer", { exact: true }).waitFor();
  for (const tab of [
    "Order performance",
    "Products & plans",
    "Sources",
    "Geography",
    "Payments",
  ]) {
    await page.getByRole("button", { name: tab, exact: true }).click();
    assert.equal(await page.locator(".error").count(), 0, tab);
  }
  await goto("/intelligence/operations");
  await page.getByRole("button", { name: "Delivery", exact: true }).click();
  await page.getByRole("button", { name: "Timing", exact: true }).click();
  await page.getByRole("heading", { name: "Order lifecycle" }).waitFor();
  await goto("/tamqo/expenses");
  await page.getByRole("button", { name: "Add expense", exact: true }).click();
  await page.getByLabel("Title", { exact: true }).fill("QA Hosting");
  await page.getByLabel("Amount (DA)", { exact: true }).fill("500");
  await page.getByRole("button", { name: "Save expense", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.getByText("QA Hosting", { exact: true }).waitFor();
  await page.getByTitle("Edit expense", { exact: true }).click();
  await page.getByLabel("Amount (DA)", { exact: true }).fill("750");
  await page.getByRole("button", { name: "Save expense", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.getByText("750 DA", { exact: true }).first().waitFor();
  await page.getByLabel("Search expenses").fill("unmatched");
  await page.getByText("No records match this view.").first().waitFor();
  await page.getByLabel("Search expenses").fill("");
  await page.getByText("QA Hosting", { exact: true }).waitFor();
  await goto("/logix/expenses");
  assert.equal(await page.getByText("QA Hosting", { exact: true }).count(), 0);
  await goto("/catalog/plans?context=TAMQO");
  await page.getByRole("button", { name: "Add plan", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("QA Annual");
  await page.getByLabel("Price (DA)", { exact: true }).fill("9000");
  await page.getByLabel("Duration Days", { exact: true }).fill("365");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.getByText("QA Annual", { exact: true }).waitFor();
  await goto("/settings/general");
  await page.getByRole("button", { name: "Add source", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("QA Website");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Make default", exact: true }).click();
  await page
    .getByRole("row")
    .filter({ hasText: "QA Website" })
    .getByText("Default", { exact: true })
    .waitFor();
  await page
    .getByRole("button", { name: "Wilayas & shipping", exact: true })
    .click();
  await page
    .getByRole("row")
    .filter({ hasText: "Alger" })
    .getByTitle("Edit configuration")
    .click();
  await page
    .getByLabel("Home Shipping Price (DA)", { exact: true })
    .fill("550");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.getByText("550 DA", { exact: true }).first().waitFor();
  await goto("/customers");
  await page.getByRole("button", { name: "View customer", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByText(order.orderNumber, { exact: true })
    .waitFor();
  await page.getByRole("button", { name: "Close dialog", exact: true }).click();
  await goto("/orders?context=ALL");
  await page.getByLabel("Business filter").selectOption("PARTNERSHIP");
  await page.getByText(order.orderNumber, { exact: true }).waitFor();
  await page.getByRole("button", { name: "More filters", exact: true }).click();
  await page.getByLabel("Commune", { exact: true }).fill("unmatched");
  await page.getByText("No orders match these filters.").first().waitFor();
  await goto("/partnership");
  await page.screenshot({
    path: path.join(output, "partnership-analytics.png"),
    fullPage: true,
  });
  await goto("/workspace");
  await page.getByLabel("Business context").selectOption("TAMQO");
  // Sub-pages are listed under their section while it is open.
  await expect(page.getByRole("link", { name: "Operations", exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "Orders", exact: true }).click();
  await expect(page.getByRole("link", { name: "Subscriptions", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Production", exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByLabel("Business context")).toHaveValue("TAMQO");
  await page.keyboard.press("Control+k");
  const command = page.getByRole("dialog", { name: "Search workspace" });
  await expect(command.getByRole("searchbox")).toBeFocused();
  await command.getByRole("searchbox").fill(order.orderNumber);
  await command.getByRole("link", { name: new RegExp(order.orderNumber) }).click();
  await expect(page.getByRole("heading", { name: order.orderNumber })).toBeVisible();
  await expect(command).toBeHidden();
  await page.getByLabel("Business context").selectOption("LOGIX");
  await expect(page.getByRole("link", { name: "Subscriptions", exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "Operations", exact: true }).click();
  await expect(page.getByRole("link", { name: "Production", exact: true })).toBeVisible();
  await page.getByLabel("Business context").selectOption("ALL");
  const { createOrder } = await import("../server/src/services/orderService.js");
  const plan = await TamqoPlan.findOne({ name: "3 Months" });
  const digital = await createOrder({
    customer: { name: "Browser Digital Customer", phoneA: "0550991122" },
    location: { wilayaId: String(browserWilaya._id), commune: "Alger Centre", address: "22 Test Street" },
    items: [{ business: "TAMQO", catalogItemId: String(plan._id), quantity: 1 }],
    delivery: { type: "HOME", exchange: false },
    payment: { method: "COD", amountPaidOnline: 0 },
  });
  await goto("/orders?status=NEW");
  await page.getByRole("checkbox", { name: `Select ${digital.orderNumber}`, exact: true }).check();
  await page.getByRole("button", { name: "Confirm selected", exact: true }).click();
  await page.getByRole("dialog", { name: "Confirm selected orders" }).getByRole("button", { name: "Confirm orders", exact: true }).click();
  await expect(page.getByText("1 confirmed.", { exact: true })).toBeVisible();
  await goto(`/orders/${digital._id}?tab=subscription`);
  const digitalTabs = page.getByRole("group", { name: "Order workspace" });
  await expect(digitalTabs.getByRole("button", { name: "Subscription", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(digitalTabs.getByRole("button", { name: "Production", exact: true })).toHaveCount(0);
  await expect(digitalTabs.getByRole("button", { name: "Delivery", exact: true })).toHaveCount(0);

  await page.setViewportSize({ width: 830, height: 1000 });
  await goto("/workspace");
  await expect(page.getByRole("link", { name: /Awaiting confirmation/ })).toBeVisible();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));

  await goto("/");
  await page.screenshot({
    path: path.join(output, "overview-populated.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await goto("/");
  const toggle = page.getByRole("button", { name: "Toggle navigation" });
  await toggle.click();
  await expect(page.getByRole("dialog", { name: "Workspace navigation" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(toggle).toBeFocused();
  await page.screenshot({
    path: path.join(output, "mobile-overview.png"),
    fullPage: true,
  });
  const width = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    viewport: window.innerWidth,
    main: document.querySelector(".main-shell").getBoundingClientRect().width,
    queue: document.querySelector(".queue-list a").getBoundingClientRect().width,
  }));
  assert.ok(width.document <= width.viewport + 1, JSON.stringify(width));
  assert.ok(width.main >= 380 && width.queue >= 160, JSON.stringify(width));
  assert.deepEqual(errors, []);
  console.log(
    "Browser verification passed: Import Data route, order creation, fulfillment, collection, analytics tabs, expense CRUD/filtering, business isolation, catalog/source/shipping configuration, customer history, order filters, mobile layout.",
  );
  console.log("Screenshots: " + output);
} catch (error) {
  await page.screenshot({
    path: path.join(output, "failure.png"),
    fullPage: true,
  });
  console.error((await page.locator("body").innerText()).slice(-5000));
  throw error;
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  await replica.stop();
}
