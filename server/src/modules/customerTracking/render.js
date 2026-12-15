import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { whatsAppUrl } from "../../domain/whatsapp.js";
import { TRACKING_LANGUAGES } from "../../../../shared/customerTracking.js";
import { telUrl } from "../advertisements/service.js";
import { stageCopy, uiText } from "./copy.js";
import { luminance, mix, shade } from "./world/iso.js";
import { renderWorld } from "./world/world.js";

// Server-rendered tracking page: readable and complete without JavaScript,
// on slow connections and with reduced motion.

const STATIC = path.resolve(import.meta.dirname, "public");
export const assetVersion = (() => {
  const hash = createHash("sha256");
  for (const file of ["track.js", "track.css"])
    try {
      hash.update(readFileSync(path.join(STATIC, file)));
    } catch {
      hash.update(file);
    }
  return hash.digest("hex").slice(0, 10);
})();

const esc = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const LOCALES = { ar: "ar-DZ-u-nu-latn", fr: "fr-DZ", en: "en-GB" };
const dates = {};
const formatter = (lang, withTime) =>
  (dates[lang + withTime] ??= new Intl.DateTimeFormat(LOCALES[lang], {
    day: "numeric", month: withTime ? "long" : "short", ...(withTime ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } : {}), timeZone: "Africa/Algiers",
  }));
const day = (lang, at) => (at ? formatter(lang, false).format(at) : "");
const moment = (lang, at) => formatter(lang, true).format(at);
const money = (lang, amount, currency) => {
  const value = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 }).format(amount || 0).replace(/\s/g, "\u00a0");
  return `<bdi>${value} ${currency === "DZD" ? (lang === "ar" ? "دج" : "DA") : esc(currency)}</bdi>`;
};
const ltr = (value) => `<bdi dir="ltr">${esc(value)}</bdi>`;

const ICONS = {
  phone: '<path d="M5.2 3.5h2.6l1.4 3.8-1.8 1.4a10 10 0 0 0 4.9 4.9l1.4-1.8 3.8 1.4v2.6c0 .9-.7 1.7-1.6 1.6C9.2 17 4 11.8 3.6 5.1c0-.9.7-1.6 1.6-1.6z"/>',
  whatsapp: '<path d="M3.5 17.5l1-3.6a7.2 7.2 0 1 1 2.7 2.6z"/><path d="M7.8 7.3c-.3 2.7 2.2 5.2 4.9 4.9l.5-1.3-1.6-.9-.8.7a4 4 0 0 1-1.5-1.5l.7-.8-.9-1.6z"/>',
  web: '<circle cx="10" cy="10" r="7"/><path d="M3 10h14M10 3c4.2 4.4 4.2 9.6 0 14M10 3c-4.2 4.4-4.2 9.6 0 14"/>',
  mail: '<rect x="3" y="5" width="14" height="10.5" rx="1.8"/><path d="M3.5 6l6.5 5 6.5-5"/>',
};
const icon = (name) => `<svg class="icon" viewBox="0 0 20 20" aria-hidden="true">${ICONS[name]}</svg>`;
const action = (href, name, label, { primary = false, attrs = "", external = false } = {}) =>
  `<a class="button${primary ? " is-primary" : ""}" href="${esc(href)}"${external ? ' target="_blank" rel="noopener noreferrer nofollow"' : ""}${attrs}>${icon(name)}<span>${label}</span></a>`;

function supportActions(profile, ui, primary) {
  const s = profile.support || {};
  return [
    s.phone && action(telUrl(s.phone), "phone", `${esc(ui.call)} ${ltr(s.phone)}`, { primary }),
    s.whatsapp && action(whatsAppUrl(s.whatsapp), "whatsapp", esc(ui.whatsapp), { external: true, primary: primary && !s.phone }),
    s.email && action(`mailto:${s.email}`, "mail", esc(ui.email)),
  ].filter(Boolean).join("");
}

function header({ profile, lang, ui, reference, href }) {
  const logo = profile.logo?.url
    ? `<img src="${esc(profile.logo.url)}" width="${profile.logo.width}" height="${profile.logo.height}" alt="${esc(profile.name)}">`
    : `<span class="wordmark">${esc(profile.name)}</span>`;
  return `<header class="top"><div class="top-brand">${logo}</div>
${reference ? `<p class="reference"><span>${esc(ui.order)}</span> ${ltr(reference)}</p>` : ""}
<nav class="languages" aria-label="${esc(ui.language)}">${TRACKING_LANGUAGES.map((l) => `<a href="${esc(href(l.key))}" lang="${l.key}" hreflang="${l.key}"${l.key === lang ? ' aria-current="true"' : ""} aria-label="${l.label}">${{ ar: "ع", fr: "FR", en: "EN" }[l.key]}</a>`).join("")}</nav></header>`;
}

// Names and places keep their own direction inside either layout.
const own = (value) => (value ? `<bdi>${esc(value)}</bdi>` : "");
const row = (label, value, cls = "") => (value ? `<div class="row${cls}"><dt>${esc(label)}</dt><dd>${value}</dd></div>` : "");

function deliverySection({ data, ui, verifyUrl, notice, canUnlock }) {
  const { customer: c, delivery: d, open } = data;
  const hidden = `<span class="masked">${esc(ui.hidden)}</span>`;
  const form = open || !canUnlock
    ? ""
    : `<form class="unlock" method="post" action="${esc(verifyUrl)}"><h3>${esc(ui.unlockTitle)}</h3><p id="unlock-help">${esc(ui.unlockText)}</p>
${notice ? `<p class="unlock-error" role="alert">${esc(notice)}</p>` : ""}
<div class="unlock-row"><input name="digits" inputmode="numeric" autocomplete="off" dir="ltr" required minlength="4" maxlength="4" pattern="[0-9٠-٩]{4}" placeholder="0000" aria-label="${esc(ui.unlockLabel)}" aria-describedby="unlock-help"><button type="submit">${esc(ui.unlock)}</button></div></form>`;
  return `<section class="card" id="details" aria-labelledby="details-title"><h2 id="details-title">${esc(d ? ui.delivery : ui.customer)}</h2><dl>
${row(ui.name, own(c.name))}${row(ui.phone, c.phone && ltr(c.phone))}${row(ui.phone2, c.phone2 && ltr(c.phone2))}
${d ? row(ui.wilaya, own(d.wilaya)) + row(ui.commune, own(d.commune)) + row(ui.address, d.address === null ? hidden : own(d.address)) + row(ui.method, d.method && esc(ui[d.method])) + row(ui.office, own(d.office)) + row(ui.agency, own(d.agency)) + row(ui.tracking, d.tracking === undefined ? "" : d.tracking === null ? hidden : ltr(d.tracking)) : ""}
</dl>${form}</section>`;
}

function orderSection({ data, ui, lang, currency, media }) {
  const m = data.money;
  const cash = (v) => money(lang, v, currency);
  return `<section class="card" id="order" aria-labelledby="order-title"><h2 id="order-title">${esc(ui.products)}</h2>
<ul class="items">${data.items.map((i) => `<li>${i.image ? `<img src="${esc(i.image)}" width="56" height="56" alt="" loading="lazy" decoding="async">` : ""}<div><strong dir="auto">${esc(i.name)}</strong>${i.specifications ? `<p dir="auto">${esc(i.specifications)}</p>` : ""}<span class="quantity">${esc(ui.quantity)} ${i.quantity}</span></div><span class="price">${cash(i.subtotal)}</span></li>`).join("")}</ul>
${media.length ? `<div class="photos"><h3>${esc(ui.photos)}</h3><div>${media.map((src) => `<a href="${esc(src)}" target="_blank" rel="noopener"><img src="${esc(src)}" width="96" height="96" alt="" loading="lazy" decoding="async"></a>`).join("")}</div></div>` : ""}
<dl class="totals">${row(ui.subtotal, cash(m.subtotal))}${m.delivery === null ? "" : row(ui.deliveryFee, m.delivery > 0 ? cash(m.delivery) : esc(ui.free))}${row(ui.total, cash(m.total), " is-total")}${m.paid === null ? "" : row(ui.paid, cash(m.paid))}${m.remaining === null ? "" : row(ui.remaining, cash(m.remaining), " is-due")}</dl></section>`;
}

// Uploaded creatives, whole and undistorted. Nothing is printed on or around
// an image except the label and that advertisement's own contact actions.
function adsSection({ ads, ui }) {
  if (!ads.length) return "";
  const creative = (ad) => {
    const img = `<img src="${esc(ad.image.url)}" srcset="${[...(ad.image.variants || []).map((v) => `${esc(v.url)} ${v.width}w`), `${esc(ad.image.url)} ${ad.image.width}w`].join(", ")}" sizes="(min-width: 760px) 560px, 92vw" width="${ad.image.width}" height="${ad.image.height}" alt="${esc(ad.alt)}" loading="lazy" decoding="async">`;
    return ad.website ? `<a class="ad-image" href="${esc(ad.website)}" target="_blank" rel="noopener noreferrer nofollow sponsored" data-ad-event="image">${img}</a>` : `<div class="ad-image">${img}</div>`;
  };
  return `<section class="ads" id="ads" aria-labelledby="ads-title"><h2 id="ads-title">${esc(ui.ads)}</h2><div class="gallery">
${ads.map((ad) => {
    const ratio = Math.round((ad.image.width / ad.image.height) * 100) / 100;
    return `<article class="ad" data-ad="${esc(ad.id)}" style="--ratio:${ratio}" aria-label="${esc(ui.adLabel)}${ad.alt ? `: ${esc(ad.alt)}` : ""}">${creative(ad)}<footer><small>${esc(ui.adLabel)}</small><div>${ad.phones.map((p) => action(p.url, "phone", ltr(p.label), { attrs: ' data-ad-event="phone"' })).join("")}${ad.whatsapp ? action(ad.whatsapp, "whatsapp", esc(ui.whatsapp), { external: true, attrs: ' data-ad-event="whatsapp"' }) : ""}${ad.website ? action(ad.website, "web", esc(ui.website), { external: true, attrs: ' data-ad-event="website"' }) : ""}</div></footer></article>`;
  }).join("\n")}
</div></section>`;
}

function footer({ profile, ui }) {
  const links = [
    profile.website && [profile.website, ui.website],
    profile.socials?.facebook && [profile.socials.facebook, "Facebook"],
    profile.socials?.instagram && [profile.socials.instagram, "Instagram"],
    profile.socials?.tiktok && [profile.socials.tiktok, "TikTok"],
    profile.privacyUrl && [profile.privacyUrl, ui.privacy],
  ].filter(Boolean);
  const support = supportActions(profile, ui, false);
  return `<footer class="bottom" id="help">${support ? `<div class="bottom-help"><h2>${esc(ui.help)}</h2><div class="actions">${support}</div></div>` : ""}
<div class="bottom-brand"><strong>${esc(profile.name)}</strong>${links.length ? `<nav>${links.map(([href, label]) => `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`).join("")}</nav>` : ""}<p>${esc(ui.privacyNote)}</p></div></footer>`;
}

const shell = ({ lang, title, colors, head = "", body, attrs = "" }) => {
  const { dir } = TRACKING_LANGUAGES.find((l) => l.key === lang);
  return `<!doctype html>
<html lang="${lang}" dir="${dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
<meta name="robots" content="noindex, nofollow, noarchive, noimageindex">
<meta name="referrer" content="no-referrer">
<meta name="format-detection" content="telephone=no">
<meta name="theme-color" content="${colors.sky}">
${head}
<link rel="stylesheet" href="/t-static/track.css?v=${assetVersion}">
<style>:root{${Object.entries(colors).map(([k, v]) => `--${k}:${v}`).join(";")}}</style>
</head>
<body${attrs}>
${body}
</body>
</html>`;
};

const pageColors = (p) => ({
  brand: p.brand,
  // Text on and in the brand color always keeps a readable contrast.
  "brand-ink": luminance(p.brand) > 0.18 ? shade(p.brand, luminance(p.brand) > 0.4 ? 0.62 : 0.45) : p.brand,
  "on-brand": luminance(p.brand) > 0.36 ? "#1d2033" : "#ffffff",
  sky: mix(p.brand, "#f6f7fb", 0.88),
  ground: mix("#f4efe7", p.brand, 0.05),
  dusk: mix("#f7ecdc", p.accent, 0.1),
});

export function renderPage({ view, ads = [], lang, notice = "", media = [], preview = false, href, verifyUrl = "", version = "" }) {
  const { profile, journey, data, currency } = view;
  const ui = uiText(lang);
  const rtl = lang === "ar";
  const copy = (key) => stageCopy(key === "RETURN" ? journey.exception : key, lang, { kind: journey.kind, pickup: data.delivery?.method === "STOP_DESK", messages: profile.messages });
  const steps = journey.steps.map((s) => ({ ...s, label: copy(s.key).label, stateText: { done: ui.done, current: ui.now, upcoming: ui.next }[s.state], date: day(lang, s.at) }));
  const situation = copy(journey.exception || steps[journey.currentIndex].key);
  const world = renderWorld({
    steps,
    currentIndex: journey.currentIndex,
    exception: journey.exception,
    complete: journey.complete,
    ships: journey.ships,
    rtl,
    colors: { primary: profile.primaryColor, accent: profile.accentColor },
    craft: profile.craft,
    artwork: profile.artwork,
    text: { escape: esc, journey: ui.journey },
  });
  const help = journey.exception ? supportActions(profile, ui, true) : "";
  const updates = [
    journey.lastUpdateAt && `${esc(ui.lastUpdate)} <time datetime="${journey.lastUpdateAt.toISOString()}">${esc(moment(lang, journey.lastUpdateAt))}</time>`,
    journey.carrierCheckedAt && `${esc(ui.carrierChecked)} <time datetime="${journey.carrierCheckedAt.toISOString()}">${esc(moment(lang, journey.carrierCheckedAt))}</time>`,
  ].filter(Boolean);
  const title = `${ui.title} · ${profile.name}`;
  return shell({
    lang,
    title,
    colors: pageColors(world.palette),
    head: `<meta property="og:title" content="${esc(title)}"><meta property="og:site_name" content="${esc(profile.name)}"><meta property="og:type" content="website">
<link rel="preload" href="/t-static/${rtl ? "arabic-600" : "latin-600"}.woff2" as="font" type="font/woff2" crossorigin>
<script type="module" src="/t-static/track.js?v=${assetVersion}"></script>`,
    attrs: ` data-version="${version}"${preview ? " data-preview" : ""}`,
    body: `<a class="skip" href="#details">${esc(ui.skip)}</a>
${header({ profile, lang, ui, reference: data.reference, href })}
<main>
<section class="journey${journey.exception ? " has-exception" : ""}" aria-labelledby="situation">
<div class="situation"><h1 id="situation">${esc(situation.label)}</h1><p class="message">${esc(situation.message)}</p>${help ? `<div class="actions">${help}</div>` : ""}${updates.length ? `<p class="updated">${updates.join('<span aria-hidden="true"> · </span>')}</p>` : ""}</div>
${world.html}
<p class="caption">${esc(journey.ships ? ui.illustration : ui.illustrationDigital)}</p>
</section>
<div class="cards">
${deliverySection({ data, ui, verifyUrl, notice, canUnlock: Boolean(verifyUrl) })}
${orderSection({ data, ui, lang, currency, media })}
</div>
${adsSection({ ads, ui })}
</main>
${footer({ profile, ui })}`,
  });
}

// Unknown, revoked and limited links share one plain page.
export function renderNotice(kind, lang = "fr") {
  const ui = uiText(lang);
  const others = TRACKING_LANGUAGES.filter((l) => l.key !== lang);
  const block = (key) => {
    const t = uiText(key);
    return `<div lang="${key}" dir="${key === "ar" ? "rtl" : "ltr"}"><h1>${esc(t[`${kind}Title`])}</h1><p>${esc(t[`${kind}Text`])}</p></div>`;
  };
  return shell({ lang, title: ui[`${kind}Title`], colors: { brand: "#33415c", "brand-ink": "#33415c", "on-brand": "#ffffff", sky: "#eef0f5", ground: "#f4efe7", dusk: "#f7ecdc" }, body: `<main class="notice">${[lang, ...others.map((l) => l.key)].map(block).join("")}</main>` });
}
