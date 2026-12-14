// Landing page studio definitions shared by the API and the ERP client.
//
// Every generated landing page follows the structure of the original
// /lp/nfc-plaques/ page: a sequence of full-width visual sections, each with a
// dedicated desktop and mobile composition, followed by a functional (web)
// checkout. The checkout is never an image.

export const SECTIONS = Object.freeze([
  {
    key: "hero",
    label: "Hero",
    objective: "Capture attention and communicate the primary value proposition.",
    brief:
      "Opening section of the page. One dominant headline with the main promise, the product shown in its best real-world context, and an obvious visual focus. It must make the visitor want to keep scrolling.",
    defaultImageCategories: ["LOGO", "PRODUCT_PHOTO", "MOCKUP", "LIFESTYLE", "DESIGN_REFERENCE", "VISUAL_IDENTITY"],
  },
  {
    key: "problem",
    label: "Problem",
    objective: "Identify and visualize the customer's problem or frustration.",
    brief:
      "Show the situation the customer lives today without the product: the frustration, the missed opportunity or the pain point, in a relatable everyday scene. Empathetic, not mocking. The product is usually absent or secondary here.",
    defaultImageCategories: ["LIFESTYLE", "USE_CASE", "DESIGN_REFERENCE", "VISUAL_IDENTITY"],
  },
  {
    key: "transformation",
    label: "Transformation",
    objective: "Demonstrate the expected improvement after using the product.",
    brief:
      "Contrast before and after: the same customer or situation, first without and then with the product. The improvement must be immediately readable.",
    defaultImageCategories: ["PRODUCT_PHOTO", "LIFESTYLE", "USE_CASE", "DESIGN_REFERENCE", "VISUAL_IDENTITY"],
  },
  {
    key: "benefits",
    label: "Benefits",
    objective: "Communicate practical advantages and customer value.",
    brief:
      "Three or four concrete benefits, each with a short title, a one-line explanation and a simple icon or visual. Only benefits that follow from the facts provided.",
    defaultImageCategories: ["PRODUCT_PHOTO", "MOCKUP", "DESIGN_REFERENCE", "VISUAL_IDENTITY"],
  },
  {
    key: "how-it-works",
    label: "How it works",
    objective: "Explain the product or service in an intuitive visual manner.",
    brief:
      "Three numbered steps that show how the customer uses the product, from first action to result. Clear sequence, one visual per step.",
    defaultImageCategories: ["PRODUCT_PHOTO", "MOCKUP", "USE_CASE", "DESIGN_REFERENCE", "VISUAL_IDENTITY"],
  },
  {
    key: "offer",
    label: "Product offer",
    objective: "Present the product, available options, and commercial offer.",
    brief:
      "Present the product(s) and the available options exactly as provided. Show the product accurately (shape, proportions, materials, colors). Prices, sizes and variants may appear only exactly as given in the inputs.",
    defaultImageCategories: ["LOGO", "PRODUCT_PHOTO", "MOCKUP", "VISUAL_IDENTITY"],
  },
  {
    key: "final-cta",
    label: "Final CTA",
    objective: "Reinforce the value proposition and motivate the customer to take action.",
    brief:
      "Closing section that restates the main promise in a short, confident line and invites the visitor to order now. Warm, aspirational scene with the product. The real order button is placed below the image by the page.",
    defaultImageCategories: ["LOGO", "PRODUCT_PHOTO", "LIFESTYLE", "VISUAL_IDENTITY"],
  },
]);
export const SECTION_KEYS = Object.freeze(SECTIONS.map((s) => s.key));
export const sectionByKey = Object.freeze(Object.fromEntries(SECTIONS.map((s) => [s.key, s])));

export const DEVICES = Object.freeze({
  DESKTOP: {
    label: "Desktop",
    size: "1536x1024",
    width: 1536,
    height: 1024,
    guidance:
      "Desktop composition, landscape 3:2, viewed full width on a large screen. Use horizontal layouts: headline and copy on one side, main visual on the other, generous whitespace.",
  },
  MOBILE: {
    label: "Mobile",
    size: "1024x1536",
    width: 1024,
    height: 1536,
    guidance:
      "Mobile composition, portrait 2:3, viewed full width on a phone. Stack the content vertically: headline at the top in large type, main visual in the middle, supporting points below. Text must stay readable at 390px wide; no small print.",
  },
});
export const DEVICE_KEYS = Object.freeze(Object.keys(DEVICES));

// Input categories of the Shared Inputs library.
export const TEXT_CATEGORIES = Object.freeze({
  PRODUCT_DESCRIPTION: "Product description",
  PRODUCT_SPECIFICATIONS: "Product specifications",
  BRAND_INFORMATION: "Brand information",
  TARGET_AUDIENCE: "Target audience",
  PAIN_POINTS: "Customer pain points",
  MARKETING_ANGLE: "Marketing angle",
  OFFER: "Promotional offer",
  PRICING: "Pricing information",
  CREATIVE_INSTRUCTIONS: "Creative instructions",
  LANGUAGE: "Language requirements",
  VISUAL_DIRECTION: "Visual direction",
  TONE: "Tone of voice",
  OTHER: "Other",
});
export const IMAGE_CATEGORIES = Object.freeze({
  LOGO: "Brand logo",
  PRODUCT_PHOTO: "Product photograph",
  MOCKUP: "Product mockup",
  LIFESTYLE: "Lifestyle photograph",
  USE_CASE: "Customer use case",
  DESIGN_REFERENCE: "Design reference",
  PREVIOUS_AD: "Previous advertisement",
  VISUAL_IDENTITY: "Visual identity reference",
  COMPETITOR_REFERENCE: "Competitor design reference",
  OTHER: "Other image",
});

// Generation states shown in the editor.
export const GENERATION_STATES = Object.freeze(["PENDING", "GENERATING", "COMPLETED", "FAILED", "CANCELLED"]);

export const LANDING_STATUSES = Object.freeze(["DRAFT", "PUBLISHED", "UNPUBLISHED", "ARCHIVED"]);
export const CHECKOUT_OBJECTIVES = Object.freeze({
  ORDER: "Product order",
  LEAD: "Lead request (call back)",
});
export const LANGUAGES = Object.freeze({
  "ar-DZ": { label: "Arabic (Algerian)", dir: "rtl" },
  ar: { label: "Arabic", dir: "rtl" },
  fr: { label: "French", dir: "ltr" },
  en: { label: "English", dir: "ltr" },
});

// Public URL path segment. Lowercase letters, digits and dashes.
export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;
// Reserved: built-in pages and the public routes of the landing router.
export const RESERVED_SLUGS = Object.freeze(["nfc-plaques", "api", "assets", "static", "preview", "admin"]);

// GPT Image models the studio knows how to estimate. The account's own model
// list (Settings → AI Configuration → Test connection) decides availability.
// Default model of a new brand configuration.
export const DEFAULT_IMAGE_MODEL = "gpt-image-2.6-sunburst";
export const IMAGE_MODELS = Object.freeze({
  "gpt-image-2.6-sunburst": { label: "GPT Image 2.6 Sunburst" },
  "gpt-image-1": { label: "GPT Image 1" },
  "gpt-image-1.5": { label: "GPT Image 1.5" },
  "gpt-image-1-mini": { label: "GPT Image 1 mini" },
});
export const IMAGE_QUALITIES = Object.freeze(["low", "medium", "high"]);
