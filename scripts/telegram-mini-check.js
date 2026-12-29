// Run after npm run build. No network calls or live credentials.
import { chromium, webkit } from "@playwright/test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
for (const engine of [chromium, webkit]) {
  const output = "test-results/telegram-" + engine.name();
  const browser = await engine.launch({ headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
    });
    page.setDefaultTimeout(5000);
    const errors = [];
    let submitted = 0,
      staged = 0;
    page.on("pageerror", (e) => errors.push(e));
    const data = {
      "/api/telegram-mini/me": {
        name: "Test",
        role: "SUPER_ADMIN",
        permissions: [],
      },
      "/api/config": {
        products: [
          { name: "Plaque NFC", price: 3500, _id: "item", active: true },
        ],
        plans: [],
        sources: [
          { name: "Messages", _id: "source", active: true, isDefault: true },
        ],
        wilayas: [{ name: "Alger", _id: "alger", active: true }],
      },
      "/api/telegram-mini/draft/draft": { id: "draft", revision: 0, count: 0 },
      "/api/customers": { items: [] },
      "/api/delivery-agencies": [
        {
          name: "Manual delivery",
          _id: "delivery",
          active: true,
          businesses: ["LOGIX"],
        },
      ],
      "/api/delivery-agencies/delivery/rates": [
        { wilayaId: "alger", homePrice: 600, active: true },
      ],
      "/api/orders": { _id: "order", orderNumber: "ORD-TEST" },
    };
    await page.route("http://localhost/**", async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname.startsWith("/api/")) {
        if (!route.request().headers()["x-telegram-init"])
          throw Error("Missing signed header");
        assert.ok(data[u.pathname], "Unexpected API " + u.pathname);
        if (route.request().method() === "POST") {
          if (u.pathname === "/api/orders") {
            submitted++;
            const input = route.request().postDataJSON();
            assert.equal(input.draftId, "draft");
            assert.equal(input.deliveryCharged, 600);
            assert.equal(input.items[0].business, "LOGIX");
            assert.equal(input.notificationImageCount, 2);
          } else if (u.pathname === "/api/telegram-mini/draft/draft") staged++;
        }
        return route.fulfill({ json: data[u.pathname] || {} });
      }
      if (u.pathname.startsWith("/assets/"))
        return route.fulfill({ path: resolve("client/dist" + u.pathname) });
      return route.fulfill({ path: resolve("client/dist/index.html") });
    });
    await mkdir(output, { recursive: true });
    await page.goto(
      "http://localhost/telegram/tenant/new/draft#tgWebAppData=test",
    );
    const input = (k) => page.locator('[name="' + k + '"]');
    const shot = async (n) => {
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
        "Horizontal overflow",
      );
      if (n !== "customer") {
        const previews = page.locator(
          n === "review" ? ".mini-artwork img" : ".staged-image img",
        );
        await previews.evaluateAll((images) =>
          Promise.all(images.map((image) => image.decode())),
        );
        assert.deepEqual(
          await previews.evaluateAll((images) =>
            images.map((image) => image.naturalWidth),
          ),
          [32, 32],
        );
      }
      await page.screenshot({
        path: output + "/" + n + ".png",
        fullPage: true,
      });
    };
    await page.waitForSelector("form");
    await shot("customer");
    await input("customerName").fill("Test Customer");
    await input("phoneA").fill("0550000000");
    await input("wilayaId").selectOption("alger");
    await input("commune").fill("Alger Centre");
    await input("address").fill("Test street");
    const submit = page.locator("button[type=submit]");
    await submit.click();
    await page.getByText("Logix", { exact: true }).first().click();
    const files = await Promise.all(
      ["red", "green"].map(async (background) => ({
        name: background + ".png",
        mimeType: "image/png",
        buffer: await sharp({
          create: { width: 32, height: 32, channels: 3, background },
        })
          .png()
          .toBuffer(),
      })),
    );
    await page.locator("input[type=file]").setInputFiles(files);
    await page.locator(".staged-image img").nth(1).waitFor();
    await shot("products");
    await submit.click();
    await input("agencyId").selectOption("delivery");
    await page
      .getByText(/4.100 DA/)
      .first()
      .waitFor({ state: "attached" });
    await page.locator(".mini-artwork img").nth(1).waitFor();
    await shot("review");
    await submit.click();
    await page.getByText(/ORD-TEST saved/).waitFor();
    assert.equal(staged, 1);
    assert.equal(submitted, 1);
    assert.deepEqual(errors, []);
    console.log(engine.name(), "passed");
  } finally {
    await browser.close();
  }
}
