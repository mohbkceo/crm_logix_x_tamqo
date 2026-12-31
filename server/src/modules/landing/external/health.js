import { scopedKey } from "../../../core/tenancy/context.js";
import { OrderSource } from "../../../models/index.js";
import { TelegramSetting } from "../../../models/telegram.js";
import { shopifyAvailable } from "../../../services/shopify/shopifySync.js";
import { deliveryTable, trackingView } from "./context.js";

// State of each part of an integration, from recorded facts.
// OK, WARNING (works, needs attention), ERROR (does not work), IDLE (ready,
// nothing received yet), OFF (not used by this page).
const row = (key, label, state, detail, at) => ({ key, label, state, detail, at: at || null });

export async function healthOf(ctx) {
  const { page, products, capabilities, settings, profile } = ctx;
  const health = page.health || {};
  const [telegram, table] = await Promise.all([
    TelegramSetting.findById(scopedKey("telegram")).select("enabled destinations._id destinations.name destinations.enabled").lean(),
    capabilities.shipping ? deliveryTable(ctx) : [],
  ]);
  const seen = health.lastRequestAt || health.lastConfigAt;
  const failing = health.lastErrorAt && (!seen || health.lastErrorAt > seen);
  const available = products.filter((p) => p.available);
  const unavailable = products.filter((p) => !p.available);
  const states = table.flatMap((w) => [w.home.state, w.desk.state]);
  const unknown = table.filter((w) => [w.home.state, w.desk.state].includes("UNKNOWN")).length;
  const view = trackingView(ctx);
  const destinations = (telegram?.destinations || []).filter((d) => d.enabled !== false && (!page.telegramDestinationIds?.length || page.telegramDestinationIds.includes(String(d._id))));
  return [
    !page.hasIntakeSecret ? row("authentication", "Authentication", "ERROR", "No secret. Generate one in Connection.")
      : failing ? row("authentication", "Authentication", "ERROR", health.lastError || "The last request failed.", health.lastErrorAt)
      : seen ? row("authentication", "Authentication", "OK", "The website signs its requests correctly.", seen)
      : row("authentication", "Authentication", "IDLE", "Secret issued. No request received from the website yet."),
    !available.length ? row("products", "Products", "ERROR", "No product can be ordered.")
      : unavailable.length ? row("products", "Products", "WARNING", `Not sold now: ${unavailable.map((p) => p.key).join(", ")}.`)
      : row("products", "Products", "OK", `${available.length} available.`),
    available.some((p) => p.price === null) ? row("pricing", "Pricing", "ERROR", "A product has no price.")
      : available.some((p) => p.currency !== ctx.currency) ? row("pricing", "Pricing", "WARNING", `Some catalog prices are not in ${ctx.currency}.`)
      : row("pricing", "Pricing", available.length ? "OK" : "OFF", { ERP: "ERP prices apply.", EXTERNAL: "The website's prices apply.", SYNCED: "Both prices must match." }[settings.pricingOwner]),
    !capabilities.shipping ? row("shipping", "Shipping", "OFF", "No product of this page is shipped.")
      : !ctx.agency ? row("shipping", "Shipping", "WARNING", "No delivery agency serves this brand. Fees are unknown and confirmed by phone.")
      : !states.some((s) => s !== "UNAVAILABLE") ? row("shipping", "Shipping", "ERROR", "No wilaya can be delivered with these rules.")
      : unknown ? row("shipping", "Shipping", "WARNING", `${unknown} wilaya(s) have a method without a known fee.`)
      : row("shipping", "Shipping", "OK", `${table.length} wilayas with ${ctx.agency.name}.`),
    !page.intakeEnabled ? row("orders", "Order reception", "OFF", "Off. Activate the page to accept orders.")
      : health.lastOrderAt ? row("orders", "Order reception", "OK", "Orders are received.", health.lastOrderAt)
      : row("orders", "Order reception", "IDLE", "Open. No order received yet."),
    !profile ? row("pixel", "Meta Pixel", "OFF", "Meta is not connected.")
      : view.pixelId ? row("pixel", "Meta Pixel", "OK", `Pixel ${view.pixelId}: ${view.browserEvents.join(", ")}.`)
      : row("pixel", "Meta Pixel", "OFF", settings.tracking.ownership === "EXTERNAL" ? "Managed by the website." : "No browser event is assigned to the ERP."),
    !profile ? row("capi", "Conversions API", "OFF", "Meta is not connected.")
      : settings.tracking.ownership === "EXTERNAL" ? row("capi", "Conversions API", "OFF", "Managed by the website.")
      : !profile.serverEnabled ? row("capi", "Conversions API", "OFF", "Server events are disabled on this Meta connection.")
      : !profile.hasCapiToken ? row("capi", "Conversions API", "ERROR", "Add a Conversions API token.")
      : profile.health?.status === "ERROR" ? row("capi", "Conversions API", "ERROR", profile.health.error || "Meta refused the last event.", profile.health.checkedAt)
      : profile.health?.status === "OK" ? row("capi", "Conversions API", profile.mode === "TEST" ? "WARNING" : "OK", profile.mode === "TEST" ? "Works, in test mode. Switch to production before launching." : "Meta accepts the events.", profile.health.checkedAt)
      : row("capi", "Conversions API", "IDLE", "Configured. No event sent yet."),
    !telegram?.enabled ? row("telegram", "Telegram", "OFF", "Telegram is not enabled for this organization.")
      : destinations.length ? row("telegram", "Telegram", "OK", `Notifies ${destinations.map((d) => d.name).join(", ")}.`)
      : row("telegram", "Telegram", "WARNING", "No active destination receives these orders."),
    !page.shopifyEnabled ? row("shopify", "Shopify", "OFF", "Orders are not copied to Shopify.")
      : !shopifyAvailable() ? row("shopify", "Shopify", "ERROR", "Shopify is not connected to this organization.")
      : available.some((p) => !page.products.find((m) => m.key === p.key)?.shopifyVariantId) ? row("shopify", "Shopify", "WARNING", "Some products have no Shopify variant.")
      : row("shopify", "Shopify", "OK", "Cash-on-delivery orders are copied to Shopify."),
    !capabilities.sync ? row("sync", "External synchronization", "OFF", "The ERP manages the checkout.")
      : health.lastSyncAt ? row("sync", "External synchronization", "OK", "Paid orders are synchronized.", health.lastSyncAt)
      : row("sync", "External synchronization", "IDLE", "Ready. No paid order received yet."),
  ];
}

export async function checklistOf(ctx) {
  const { page, products, settings, capabilities, landing } = ctx;
  const health = page.health || {};
  const source = page.sourceId ? await OrderSource.exists({ _id: page.sourceId, active: true }) : await OrderSource.exists({ isDefault: true, active: true });
  const available = products.some((p) => p.available && p.price !== null);
  const item = (key, label, done, required, detail) => ({ key, label, done: Boolean(done), required, detail });
  return [
    item("setup", "Finish the setup", landing.external?.setupCompletedAt || landing.external?.adopted, true, "Complete the setup steps."),
    item("products", "Select a product that can be ordered", available, true, "Select at least one active product with a price."),
    item("source", "Set an order source", source, true, "Choose an order source, or set a default one in Settings → General."),
    item("secret", "Generate the secret", page.hasIntakeSecret, true, "Generate the secret and add it to the website's server."),
    item("connected", "Receive a signed request from the website", health.lastRequestAt || health.lastConfigAt, false, "Deploy the integration, then call the health endpoint from the website."),
    item("test", "Receive a test order from the website", health.lastTestOrderAt || health.lastOrderAt, false, "Send one order to the test endpoint from the website."),
    ...(capabilities.tracking && settings.tracking.ownership !== "EXTERNAL" && ctx.profile?.serverEnabled
      ? [item("meta", "Verify the Conversions API", ctx.profile.health?.status === "OK", false, "Send a test event from this page's Meta connection.")]
      : []),
  ];
}
