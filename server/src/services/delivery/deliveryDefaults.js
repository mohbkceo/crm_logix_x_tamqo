import { Organization } from "../../core/tenancy/models.js";
import { activeOrganizationId, currentIsLegacy, runUnscoped, withOrganization } from "../../core/tenancy/context.js";
import { Wilaya } from "../../models/index.js";
import { DeliveryAgency, DeliveryRate } from "../../models/delivery.js";
import { AppError } from "../../errors.js";
import { ALGERIA, defaultWilayas, parentWilaya } from "../../data/algeria.js";
import { territoryName } from "../../../../shared/abexTerritories.js";
import { providerFor } from "./deliveryProviderFactory.js";

const offered = ({ home, desk }) => home > 0 || desk > 0;
// Another request may be filling the same list: its rows are kept.
const insertMissing = (Model, rows) =>
  Model.insertMany(rows, { ordered: false }).catch((error) => {
    if (error.code !== 11000) throw error;
  });

// Wilayas of an Algerian organization that has none yet. An organization with
// its own list, even a partial one, is never modified.
export async function ensureWilayas() {
  if (currentIsLegacy() || (await Wilaya.exists({}))) return false;
  const organization = await Organization.findById(activeOrganizationId()).select("country").lean();
  if ((organization?.country || "DZ") !== "DZ") return false;
  await insertMissing(Wilaya, defaultWilayas());
  return true;
}

// Starting rates of an agency that has none, from the organization's list.
export async function ensureAgencyRates(agencyId) {
  if (currentIsLegacy() || (await DeliveryRate.exists({ agencyId }))) return false;
  const wilayas = await Wilaya.find().lean();
  await insertMissing(
    DeliveryRate,
    wilayas.map((w) => ({
      agencyId, wilayaId: w._id, homePrice: w.homeShippingPrice || 0, deskPrice: w.deskShippingPrice || 0, active: w.active,
    })),
  );
  return true;
}

// List and rates of an organization that had no wilaya at all.
export async function ensureDeliveryDefaults() {
  if (!(await ensureWilayas())) return false;
  for (const agency of await DeliveryAgency.find().select("_id").lean()) await ensureAgencyRates(agency._id);
  return true;
}

// A new agency starts with ABEX's live rates when it is connected to ABEX.
// Without an answer from ABEX it keeps the default ones.
export async function startAgencyRates(agency) {
  if (currentIsLegacy()) return;
  await ensureWilayas();
  if (!(await ensureAgencyRates(agency._id))) return;
  if (agency.apiProvider === "ABEX" && agency.credentialsConfigured && agency.capabilities?.pricing)
    await applyAbexRates(agency).catch((error) => {
      if (!(error instanceof AppError)) throw error;
    });
}

// Startup: organizations that deliver but were created without a list.
export async function backfillDeliveryDefaults() {
  const [listed, delivering] = await runUnscoped(async () => [
    await Wilaya.distinct("organizationId"),
    await DeliveryAgency.distinct("organizationId"),
  ]);
  const organizations = await runUnscoped(() =>
    Organization.find({
      legacy: { $ne: true },
      _id: { $nin: listed.filter(Boolean) },
      $or: [{ modules: "delivery" }, { _id: { $in: delivering.filter(Boolean) } }],
    }).select("_id").lean(),
  );
  for (const { _id } of organizations) await withOrganization(_id, ensureDeliveryDefaults);
  return organizations.length;
}

// Prices the supplier pays, as ABEX's own portal shows them. ABEX uses 1 DA
// as a placeholder where a method is not offered.
function abexPrice(row, type) {
  const found = row.prices.find((p) => p.deliveryType === type);
  const price = found && (found.discountedPriceTtc ?? found.discountedPrice ?? found.priceTtc ?? found.price);
  return price > 1 ? price : 0;
}

// ABEX rates by wilaya code. ABEX prices every wilaya as a whole, except the
// supplier's own, which it lists commune by commune.
export function abexRatesByWilaya(rows) {
  const names = new Map(ALGERIA.map((w) => [territoryName(w.name), w.code]));
  const rates = new Map();
  const local = [];
  for (const row of rows) {
    const rate = { home: abexPrice(row, "home"), desk: abexPrice(row, "pickup-point") };
    const level = row.level?.toLowerCase();
    const code =
      level === "wilaya" && Number.isInteger(row.code)
        ? String(row.code).padStart(2, "0")
        : !level || level === "wilaya"
          ? names.get(territoryName(row.name))
          : undefined;
    if (code) rates.set(code, rate);
    else local.push({ name: territoryName(row.name), rate });
  }
  if (local.length) {
    const listed = new Set(local.map((l) => l.name));
    const own = ALGERIA.filter((w) => !w.parent)
      .map((w) => ({ code: w.code, count: w.communes.filter(([name]) => listed.has(territoryName(name))).length }))
      .sort((a, b) => b.count - a.count)[0];
    // One rate per wilaya: the one most of its communes have.
    const votes = new Map();
    for (const { rate } of local) {
      const key = `${rate.home}/${rate.desk}`;
      votes.set(key, { rate, count: (votes.get(key)?.count || 0) + 1 });
    }
    if (own.count > local.length / 2 && !rates.has(own.code))
      rates.set(own.code, [...votes.values()].sort((a, b) => b.count - a.count)[0].rate);
  }
  return rates;
}

// Replaces an agency's rates with the current ABEX ones. Wilayas ABEX does not
// price keep their rate. A wilaya disabled by the user stays disabled; one
// that had no price because nobody delivered there is enabled.
export async function applyAbexRates(agency) {
  const provider = await providerFor(agency._id, "pricing");
  const live = abexRatesByWilaya(await provider.getRates());
  const [wilayas, existing] = await Promise.all([Wilaya.find().lean(), DeliveryRate.find({ agencyId: agency._id }).lean()]);
  const rateOf = new Map(existing.map((r) => [String(r.wilayaId), r]));
  const rateOps = [], wilayaOps = [], missing = [];
  let updated = 0;
  for (const w of wilayas) {
    const code = String(w.agencyId).padStart(2, "0");
    const rate = live.get(code) || live.get(parentWilaya(code));
    if (!rate) {
      missing.push(w.name);
      continue;
    }
    const old = rateOf.get(String(w._id));
    const active = offered(rate) && (!old || old.active || !offered({ home: old.homePrice, desk: old.deskPrice }));
    if (!old || old.homePrice !== rate.home || old.deskPrice !== rate.desk || old.active !== active) updated++;
    rateOps.push({
      updateOne: {
        filter: { agencyId: agency._id, wilayaId: w._id },
        update: { $set: { homePrice: rate.home, deskPrice: rate.desk, active } },
        upsert: true,
      },
    });
    // The legacy workspace maintains its wilaya list by hand.
    if (!currentIsLegacy())
      wilayaOps.push({
        updateOne: {
          filter: { _id: w._id },
          update: {
            $set: {
              homeShippingPrice: rate.home, deskShippingPrice: rate.desk,
              active: offered(rate) && (w.active || !offered({ home: w.homeShippingPrice, desk: w.deskShippingPrice })),
            },
          },
        },
      });
  }
  if (!rateOps.length) throw new AppError("ABEX returned no rate for your wilayas.", 409, "ABEX_PRICING_NOT_FOUND");
  await DeliveryRate.bulkWrite(rateOps);
  if (wilayaOps.length) await Wilaya.bulkWrite(wilayaOps);
  return { total: rateOps.length, updated, missing };
}
