import { createHmac, timingSafeEqual } from "node:crypto";

// Signed record of a checkout quote. An online payment takes time: if a price
// changes between the quote and the payment, the order keeps what the
// customer paid. Only the ERP can produce a valid value.
export const QUOTE_TTL_MS = 24 * 3600000;
const key = () =>
  createHmac("sha256", process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY || process.env.SESSION_SECRET || "")
    .update("logix-intake-quote-v1")
    .digest();
const sign = (body) => createHmac("sha256", key()).update(body).digest();

export function signQuote({ pageId, plan, body, now = Date.now() }) {
  const data = {
    p: String(pageId),
    i: plan.lines.map((l) => [l.mapping.key, l.quantity, l.unitPrice]),
    s: plan.ships ? [plan.wilaya.agencyId, body.shipping.method, plan.shippingKnown ? plan.shippingFee : null] : null,
    t: now,
  };
  const text = Buffer.from(JSON.stringify(data)).toString("base64url");
  return `${text}.${sign(text).toString("base64url")}`;
}

// Prices of a quote, only when it is authentic, recent and for this order.
export function honoredQuote(token, { pageId, body, now = Date.now() }) {
  if (typeof token !== "string" || !/^[\w-]+\.[\w-]+$/.test(token)) return null;
  const [text, sig] = token.split(".");
  const expected = sign(text);
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const data = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
  if (data.p !== String(pageId) || now < data.t || now - data.t > QUOTE_TTL_MS) return null;
  const same = (rows) => JSON.stringify(rows.map(([k, q]) => [k, q]).sort());
  if (same(data.i) !== same(body.items.map((i) => [i.key, i.quantity]))) return null;
  const shipping = body.shipping;
  const sameAddress = data.s && shipping && data.s[0] === shipping.wilayaCode.padStart(2, "0") && data.s[1] === shipping.method;
  return {
    items: data.i.map(([k, , unitPrice]) => ({ key: k, unitPrice })),
    ...(sameAddress ? { shipping: data.s[2] } : {}),
  };
}
