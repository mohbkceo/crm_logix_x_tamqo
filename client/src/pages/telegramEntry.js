// Suggestions only. Do not infer missing contact details or parse prices.
export function suggestedOrder(form, text, config) {
  if (!text) return form;
  const lines = text
    .trim()
    .split(/\n+/)
    .map((line) => line.trim());
  const phone = text.match(/(?:\+213|0)[567](?:[ .-]?\d){8}(?!\d)/)?.[0];
  if (phone) form.customer.phoneA = phone.replace(/[ .-]/g, "");
  if (
    lines.length > 1 &&
    /^[\p{L} .'-]{3,70}$/u.test(lines[0]) &&
    lines[0].includes(" ")
  )
    form.customer.name = lines[0];
  if (/(?:stop[ -]?desk|bureau|مكتب)/i.test(text))
    form.delivery.type = "STOP_DESK";
  const normalize = (s) =>
    s.normalize("NFD").replace(/\p{M}/gu, "").replace(/×/g, "x").toLowerCase();
  const input = normalize(text);
  const matches = (items) =>
    items.filter((i) => i.active && input.includes(normalize(i.name)));
  const provinces = matches(config.wilayas);
  if (provinces.length === 1) form.location.wilayaId = provinces[0]._id;
  const products = matches(config.products);
  const qty = text.match(/(\d{1,4})\s*(?:pi[eè]ces?|pcs?|قطع|حبات)/i);
  if (products.length === 1) {
    const item = products[0];
    form.items.push({
      _key: 0,
      business: "LOGIX",
      catalogItemId: item._id,
      unitPrice: item.price,
      quantity: qty ? Number(qty[1]) : 1,
      isRenewal: false,
    });
  }
  return form;
}
export async function saveDraft(api, mini, form, images) {
  const body = new FormData();
  body.append("revision", mini.revision);
  body.append("form", JSON.stringify(form));
  for (const { file } of images) body.append("image", file);
  return api("/telegram-mini/draft/" + mini.id, { method: "POST", body });
}
