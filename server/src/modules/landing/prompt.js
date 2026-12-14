import { Brand } from "../../core/tenancy/models.js";
import { resolveCatalogItem } from "../../services/catalogService.js";
import { BrandResource } from "./models.js";
import {
  DEVICES,
  IMAGE_CATEGORIES,
  LANGUAGES,
  SECTIONS,
  TEXT_CATEGORIES,
  sectionByKey,
} from "../../../../shared/landingStudio.js";

// Builds the exact content of one generation request.
//
// Exclusion guarantee: the request is assembled only from the inputs the
// section includes. Nothing is summarized or paraphrased by the system, so an
// excluded input cannot re-enter through a generated summary; and the Hero
// composition is used as a visual reference only when it was itself generated
// without any input this section excludes.
export const MAX_REFERENCE_IMAGES = 10;
const MAX_TEXT = 4000;

// Current ERP price of each checkout offer (the ERP is authoritative).
export async function offerPrices(page) {
  const prices = [];
  for (const offer of page.checkout?.offers || []) {
    const item = await resolveCatalogItem(page.brandCode, String(offer.catalogItemId), {}).catch(() => null);
    prices.push({
      key: offer.key,
      label: offer.label,
      price: item ? (offer.unitPrice ?? item.price) : null,
      currency: item?.currency || "DZD",
      available: Boolean(item),
    });
  }
  return prices;
}

const money = (amount, currency = "DZD") =>
  currency === "DZD" ? `${new Intl.NumberFormat("fr-DZ").format(amount)} DA` : `${amount} ${currency}`;

// Inherited inputs keep pointing at their source; their text is read live,
// so a product description or price changed in the ERP is used as is.
export async function resolveInputs(page, inputs) {
  const resolved = [];
  let brand, prices;
  for (const input of inputs) {
    const base = {
      id: String(input._id),
      kind: input.kind,
      category: input.category,
      label: input.label,
      source: input.source,
      ref: input.sourceRef,
      assetId: input.assetId ? String(input.assetId) : undefined,
      text: input.text || "",
    };
    if (input.kind === "TEXT" && input.source === "BRAND") {
      if (input.sourceRef === "brand:name") {
        brand ??= await Brand.findOne({ code: page.brandCode }).lean();
        base.text = `Brand name: ${brand?.name || page.brandCode}`;
      } else if (input.sourceRef) {
        const resource = await BrandResource.findOne({ _id: input.sourceRef, active: true }).lean().catch(() => null);
        if (!resource) continue;
        base.text = resource.text;
      }
    }
    if (input.kind === "TEXT" && input.source === "PRODUCT") {
      if (input.sourceRef === "offers:pricing") {
        prices ??= await offerPrices(page);
        const lines = prices.filter((p) => p.available).map((p) => `${p.label}: ${money(p.price, p.currency)}`);
        if (!lines.length) continue;
        base.text = `Prices (exactly as sold, from the ERP):\n${lines.join("\n")}`;
        base.prices = prices.filter((p) => p.available).map(({ key, label, price, currency }) => ({ key, label, price, currency }));
      } else if (input.sourceRef) {
        const item = await resolveCatalogItem(page.brandCode, String(input.sourceRef), { allowInactive: true }).catch(() => null);
        if (!item) continue;
        base.text = [`Product: ${item.name}`, item.description && `Description: ${item.description}`]
          .filter(Boolean)
          .join("\n");
      }
    }
    if (input.kind === "TEXT" && !base.text.trim()) continue;
    if (input.kind === "IMAGE" && !base.assetId) continue;
    base.text = base.text.slice(0, MAX_TEXT);
    resolved.push(base);
  }
  return resolved;
}

// The inputs one section uses: shared inputs minus its exclusions, plus its
// own local inputs.
export function sectionInputs(page, sectionKey) {
  const section = page.sections.find((s) => s.key === sectionKey);
  const excluded = new Set((section?.excludedInputIds || []).map(String));
  const shared = (page.inputs || []).filter((i) => !excluded.has(String(i._id)));
  return { section, excluded, shared, local: section?.localInputs || [] };
}

// Decides whether the Hero composition may serve as style reference.
export function heroReferenceDecision(page, sectionKey, heroGeneration) {
  if (sectionKey === "hero") return { use: false };
  const section = page.sections.find((s) => s.key === sectionKey);
  if (!section?.useHeroReference) return { use: false, reason: "Hero reference turned off for this section." };
  if (!heroGeneration) return { use: false, reason: "No approved Hero composition for this device yet." };
  const excluded = new Set((section.excludedInputIds || []).map(String));
  const used = [...(heroGeneration.manifest?.textInputs || []), ...(heroGeneration.manifest?.imageInputs || [])];
  const conflicts = used.filter((i) => excluded.has(String(i.id)));
  if (conflicts.length)
    return {
      use: false,
      reason: `Hero reference skipped: the Hero was generated with ${conflicts.map((c) => `"${c.label}"`).join(", ")}, which this section excludes.`,
    };
  return { use: true };
}

const languageRule = (language) => {
  const def = LANGUAGES[language] || LANGUAGES.en;
  if (language === "ar-DZ")
    return "All visible text is in Algerian Arabic (Darija) written in Arabic script, right to left, like the texts provided. Product or brand names written in Latin script in the inputs stay in Latin script. Arabic letters must be correctly joined and never mirrored, broken or reversed.";
  if (def.dir === "rtl")
    return `All visible text is in ${def.label}, right to left. Arabic letters must be correctly joined and never mirrored, broken or reversed.`;
  return `All visible text is in ${def.label}.`;
};

const RULES = [
  "Professional, conversion-oriented commercial design: one clear focal point, strong visual hierarchy, a short bold headline and very few supporting words. Text is large, high-contrast and readable.",
  "Use only the facts given in the inputs. Never invent prices, discounts, promotions, guarantees, delivery promises, ratings, reviews, testimonials, customer counts, certifications, statistics or technical specifications.",
  "Any price shown must be exactly one of the prices listed in the inputs, with its currency. If no price is listed, show no price.",
  "Show products faithfully to the reference photographs: same shape, proportions, colors, materials and markings. Do not add features the product does not have.",
  "Use a provided logo exactly as given; never redraw, distort or invent a logo.",
  "Do not draw any order form, input field, checkout, payment widget, phone number, QR code meant to be scanned, or fake buttons. The website renders the real order form below the images.",
  "No watermark, no placeholder or lorem ipsum text, no UI chrome, no device frames unless the inputs ask for them.",
  "Keep all important text and the product at least 5% away from every edge.",
];

// Builds the manifest (what is used, and why) and the prompt for one
// section and device. `hero` is the approved Hero generation, if any.
export async function buildRequest(page, sectionKey, device, { hero, mode = "GENERATE", editInstructions, brandName } = {}) {
  const def = sectionByKey[sectionKey];
  const deviceDef = DEVICES[device];
  const { section, excluded, shared, local } = sectionInputs(page, sectionKey);
  const inputs = await resolveInputs(page, [...shared, ...local]);
  const localIds = new Set(local.map((i) => String(i._id)));
  const texts = inputs.filter((i) => i.kind === "TEXT");
  const images = inputs.filter((i) => i.kind === "IMAGE");
  const heroDecision = mode === "EDIT" ? { use: false } : heroReferenceDecision(page, sectionKey, hero);
  const enabled = page.sections.filter((s) => s.enabled).sort((a, b) => a.order - b.order);
  const position = enabled.findIndex((s) => s.key === sectionKey) + 1;
  const prices = texts.flatMap((t) => t.prices || []);
  // The brand name is itself an input: excluded, it is not written either.
  const brand = texts.some((t) => t.ref === "brand:name") ? `the brand "${brandName || page.brandCode}"` : "a brand";

  const manifest = {
    sectionKey,
    device,
    size: deviceDef.size,
    language: page.language,
    excludedInputIds: [...excluded],
    textInputs: texts.map((t) => ({ id: t.id, label: t.label, category: t.category, source: t.source, local: localIds.has(t.id), text: t.text })),
    imageInputs: images.map((i) => ({ id: i.id, label: i.label, category: i.category, source: i.source, local: localIds.has(i.id), assetId: i.assetId })),
    heroReference: heroDecision.use ? { generationId: String(hero._id), assetId: String(hero.assetId) } : null,
    heroReferenceNote: heroDecision.reason || null,
    instructions: section?.instructions || "",
    priceSnapshot: prices,
  };

  const referenceLines = [];
  let n = 0;
  if (mode === "EDIT") referenceLines.push(`Image ${++n}: the current composition of this section, to be edited.`);
  if (manifest.heroReference)
    referenceLines.push(
      `Image ${++n}: the approved Hero section of this same landing page. Match its color palette, typography style, lighting, photographic treatment and overall art direction so both sections belong to one page. Do not copy its layout, headline or text.`,
    );
  if (mode !== "EDIT")
    for (const image of images) {
      const kind = IMAGE_CATEGORIES[image.category] || "Reference image";
      const how = {
        LOGO: "use exactly as provided",
        PRODUCT_PHOTO: "reproduce this product faithfully",
        MOCKUP: "reproduce this product faithfully",
        DESIGN_REFERENCE: "use only as style inspiration, do not copy",
        COMPETITOR_REFERENCE: "use only as loose inspiration for quality level; never copy its design, branding or text",
        PREVIOUS_AD: "use as style inspiration",
        VISUAL_IDENTITY: "follow this visual identity",
      }[image.category] || "use as visual reference";
      referenceLines.push(`Image ${++n}: ${kind} — "${image.label}" (${how}).`);
    }

  const factLines = texts.map((t, i) => `[${i + 1}] ${TEXT_CATEGORIES[t.category] || t.label} — ${t.label}:\n${t.text}`);
  const prompt =
    mode === "EDIT"
      ? [
          `Edit the attached image, which is the ${def.label} section (${deviceDef.label.toLowerCase()} composition) of a landing page for ${brand}.`,
          `Apply only these changes:\n${String(editInstructions || "").trim()}`,
          "Keep everything else identical: layout, product, colors, typography, text and proportions.",
          languageRule(page.language),
          `Rules:\n- ${RULES.join("\n- ")}`,
        ].join("\n\n")
      : [
          `Design one section of a high-converting landing page for ${brand}. The page is a vertical sequence of full-width image sections that tell one coherent sales story, followed by a real web order form that is not part of this image.`,
          `Section ${position} of ${enabled.length}: ${def.label}.\nObjective: ${def.objective}\nCreative brief: ${def.brief}`,
          deviceDef.guidance,
          languageRule(page.language),
          factLines.length ? `Inputs (the only facts you may use):\n${factLines.join("\n\n")}` : "No text inputs were provided: keep the text minimal and generic, without any factual claim.",
          referenceLines.length ? `Reference images, attached in this order:\n${referenceLines.join("\n")}` : "",
          manifest.instructions ? `Additional instructions for this section:\n${manifest.instructions}` : "",
          `Rules:\n- ${RULES.join("\n- ")}`,
        ]
          .filter(Boolean)
          .join("\n\n");

  const referenceAssetIds = [
    ...(manifest.heroReference ? [manifest.heroReference.assetId] : []),
    ...(mode === "EDIT" ? [] : images.map((i) => i.assetId)),
  ];
  return { manifest, prompt: prompt.slice(0, 31000), referenceAssetIds };
}

export const SECTION_LIST = SECTIONS;
