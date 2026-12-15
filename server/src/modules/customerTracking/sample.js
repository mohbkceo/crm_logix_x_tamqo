// An invented order for administrators' previews. It is never stored and
// contains no customer data.
const STATUS = { RECEIVED: "NEW", CONFIRMED: "CONFIRMED", PREPARING: "PREPARING", PRODUCTION: "PREPARING", READY: "READY_TO_SHIP", SHIPPED: "SHIPPED", OUT_FOR_DELIVERY: "OUT_FOR_DELIVERY", DELIVERED: "DELIVERED", ACTIVE: "CONFIRMED", COMPLETED: "DELIVERED" };
const FLOW = ["NEW", "CONFIRMED", "PREPARING", "READY_TO_SHIP", "SHIPPED", "OUT_FOR_DELIVERY", "DELIVERED"];
const TEXT = {
  ar: { name: "أمينة بن علي", product: "منتج تجريبي", spec: "لون أزرق، مع الشعار", wilaya: "الجزائر", commune: "باب الزوار", address: "حي 5 جويلية، عمارة 12" },
  fr: { name: "Amina Benali", product: "Produit d'exemple", spec: "Couleur bleue, avec logo", wilaya: "Alger", commune: "Bab Ezzouar", address: "Cité du 5 Juillet, bâtiment 12" },
  en: { name: "Amina Benali", product: "Sample product", spec: "Blue, with logo", wilaya: "Algiers", commune: "Bab Ezzouar", address: "5 July district, building 12" },
};

export function sampleOrder({ brandCode, kind, stage, exception, lang }) {
  const t = TEXT[lang];
  const ships = ["CUSTOM", "PHYSICAL"].includes(kind);
  const reached = { FAILED_DELIVERY: "OUT_FOR_DELIVERY", RETURNING: "SHIPPED", RETURNED: "SHIPPED", CANCELLED: "CONFIRMED" }[exception] || STATUS[stage] || "PREPARING";
  const now = Date.now();
  const past = FLOW.slice(0, FLOW.indexOf(reached) + 1).filter((s) => ships || ["NEW", "CONFIRMED", "PREPARING", "DELIVERED"].includes(s));
  const total = past.length + (exception ? 1 : 0);
  const at = (i) => new Date(now - (total - i) * 20 * 3600000);
  const made = kind === "CUSTOM" && (stage === "PRODUCTION" || FLOW.indexOf(reached) > 2);
  const history = [...past, ...(exception ? [exception] : [])].map((status, i) => ({ status, at: at(i) }));
  return {
    order: {
      orderNumber: "ORD-0000-000000",
      createdAt: at(0),
      customer: { name: t.name, phoneA: "0550 00 00 00", phoneB: "" },
      requiresShipping: ships,
      location: ships ? { wilayaName: t.wilaya, commune: t.commune, address: t.address } : undefined,
      delivery: ships ? { type: "HOME", agencyName: "—" } : undefined,
      items: [{ business: brandCode, type: kind === "SUBSCRIPTION" ? "PLAN" : "PRODUCT", name: t.product, specifications: t.spec, quantity: 2, unitPrice: 2900, subtotal: 5800 }],
      tracking: kind === "CUSTOM" && !["CANCELLED"].includes(exception) ? { stage: stage === "PRODUCTION" && !exception ? "AT_PRODUCTION" : FLOW.indexOf(reached) > 2 ? "READY_TO_SHIP" : "PREPARING" } : undefined,
      tamqoActivatedAt: stage === "ACTIVE" ? new Date(now) : undefined,
      productRevenue: 5800,
      deliveryCharged: ships ? 600 : 0,
      totalOrderValue: ships ? 6400 : 5800,
      payment: { amountPaidOnline: 2000, amountCollected: 0 },
      status: exception || reached,
      statusHistory: history,
    },
    shipment: null,
    events: made ? [{ previousStage: "PREPARING", newStage: "AT_PRODUCTION", at: new Date(+at(2) + 12 * 3600000) }] : [],
  };
}
