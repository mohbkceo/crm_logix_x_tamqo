import { chromium, expect } from "@playwright/test";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
process.env.NODE_ENV = "test";
process.env.PLATFORM_ENABLED = "true";
process.env.CLIENT_URL = "http://127.0.0.1:4047";
const { app } = await import("../server/src/app.js");
const replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
await mongoose.connect(replica.getUri("platform_browser"));
await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
const server = app.listen(4047, "127.0.0.1");
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  page.on("pageerror", (e) => console.error(e.message));
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  const fill = (label, value) =>
    page.getByLabel(label, { exact: true }).fill(value);
  await page.goto(process.env.CLIENT_URL + "/platform");
  await click("Create an account");
  await fill("Full name", "Owner");
  await fill("Email", "browser@example.test");
  await fill("Password", "browser-long-password");
  await click("Register");
  const create = async (name, template) => {
    await fill("Organization name", name);
    await page.getByLabel("Business model").selectOption(template);
    await click("Enter workspace");
    await expect(
      page.getByRole("heading", { name, exact: true }),
    ).toBeVisible();
  };
  await create("Shop", "Ecommerce");
  await click("Products");
  await fill("Product name", "Parcel");
  await fill("SKU", "P-1");
  await fill("Price in minor units", "1200");
  await click("Add product");
  await expect(page.locator("article")).toContainText("P-1");
  await click("Orders");
  await fill("Customer", "Private customer");
  await fill("Phone", "123456789");
  await fill("Shipping address", "Main street");
  await click("Create order");
  await click("Confirm");
  await expect(page.locator("article")).toContainText("open");
  const select = (label) =>
    page.getByLabel("Organization", { exact: true }).selectOption({ label });
  await select("Create or join");
  await create("Studio", "Services");
  await click("Orders");
  await expect(page.getByText("No records yet.")).toBeVisible();
  await expect(
    page.getByText("Private customer", { exact: false }),
  ).toHaveCount(0);
  await select("Shop");
  await expect(
    page.getByRole("heading", { name: "Shop", exact: true }),
  ).toBeVisible();
  await click("Orders");
  await expect(page.locator("article")).toContainText("Private customer");
  await click("Sign out");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  console.log("Platform browser passed");
} finally {
  await browser.close();
  server.close();
  await mongoose.disconnect();
  await replica.stop();
}
