// Public order tracking and advertisements: definitions shared by the API
// and the workspace.

export const TRACKING_LANGUAGES = Object.freeze([
  { key: "ar", label: "العربية", dir: "rtl" },
  { key: "fr", label: "Français", dir: "ltr" },
  { key: "en", label: "English", dir: "ltr" },
]);
export const TRACKING_LANGUAGE_KEYS = Object.freeze(TRACKING_LANGUAGES.map((l) => l.key));

// Customer-facing stages in lifecycle order. They are derived from the
// order's recorded state; nobody maintains them by hand.
export const CUSTOMER_STAGES = Object.freeze([
  "RECEIVED",
  "CONFIRMED",
  "PAYMENT",
  "PREPARING",
  "PRODUCTION",
  "REVIEW",
  "READY",
  "SHIPPED",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "ACTIVE",
  "COMPLETED",
]);
export const CUSTOMER_STAGE_LABELS = Object.freeze({
  RECEIVED: "Order received",
  CONFIRMED: "Confirmed",
  PAYMENT: "Payment verified",
  PREPARING: "Preparing",
  PRODUCTION: "In production",
  REVIEW: "Client review",
  READY: "Ready to ship",
  SHIPPED: "Shipped",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Delivered",
  ACTIVE: "Activated",
  COMPLETED: "Completed",
});
// Alternative endings and interruptions of the journey.
export const CUSTOMER_EXCEPTIONS = Object.freeze(["FAILED_DELIVERY", "RETURNING", "RETURNED", "CANCELLED"]);
export const CUSTOMER_EXCEPTION_LABELS = Object.freeze({
  FAILED_DELIVERY: "Delivery attempt failed",
  RETURNING: "Returning",
  RETURNED: "Returned",
  CANCELLED: "Cancelled",
});

// What the brand makes: decides the objects drawn in the studio, workshop
// and packing scenes.
export const CRAFTS = Object.freeze([
  { key: "nfc", label: "NFC and personalized products" },
  { key: "print", label: "Printing and signage" },
  { key: "textile", label: "Clothing and textile" },
  { key: "generic", label: "General products" },
]);
export const CRAFT_KEYS = Object.freeze(CRAFTS.map((c) => c.key));

// Advertisements -------------------------------------------------------------
export const AD_STATUSES = Object.freeze(["DRAFT", "ACTIVE", "PAUSED", "ARCHIVED"]);
export const AD_PRIORITIES = Object.freeze([
  { value: 3, label: "High" },
  { value: 2, label: "Normal" },
  { value: 1, label: "Low" },
]);
export const AD_ADVERTISERS = Object.freeze([
  { key: "BRAND", label: "One of our brands" },
  { key: "EXTERNAL", label: "External advertiser" },
]);
export const AD_EVENTS = Object.freeze({
  impression: "impressions",
  image: "imageClicks",
  phone: "phoneClicks",
  whatsapp: "whatsappClicks",
  website: "websiteClicks",
});
export const MAX_ADS_PER_PAGE = 6;
