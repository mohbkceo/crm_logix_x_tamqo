import { z } from "zod";
import { withOrganization } from "../../../core/tenancy/context.js";
import { regionsFor } from "../../../data/algeria.js";
import { Wilaya } from "../../../models/index.js";
import { API_PATH, API_VERSION, applicableEndpoints, endpointById, ERRORS, SIGNATURE_WINDOW_S } from "../../../services/intake/intakeContract.js";
import { priceRequest } from "../../../services/intake/intakePricing.js";
import { apiBaseUrl, apiOrigin, deliveryTable } from "./context.js";
import { exampleResponse } from "./api.js";
import { snippet, SNIPPET_LANGUAGES } from "./snippets.js";

// Documentation of one page, produced from the endpoint registry, the
// request schemas the API validates with, and the API's own handlers run on
// this page's configuration. Nothing here is written by hand per endpoint.

// ---------------------------------------------------------------------------
// Example requests

const PHONES = { DZ: "0550000000", FR: "+33612345678", MA: "+212612345678", TN: "+21620123456" };
export const EXAMPLE_KEY = "3f0c2a54-9d1b-4c6e-8a77-5b2f1e6d9c10";

export async function exampleRequests(ctx) {
  const { settings, capabilities } = ctx;
  const sold = ctx.products.filter((p) => p.available);
  const chosen = sold.length ? sold.slice(0, settings.objective === "MIXED" ? 2 : 1) : [{ key: "product-key", minQuantity: 1, price: 1000, ships: true }];
  const items = chosen.map((p) => ({ key: p.key, quantity: p.minQuantity, ...(settings.pricingOwner !== "ERP" ? { unitPrice: p.price ?? 0 } : {}) }));
  const table = capabilities.shipping ? await deliveryTable(ctx) : [];
  const usable = (w) => ["home", "desk"].find((m) => w[m].state !== "UNAVAILABLE");
  const known = (w) => ["AVAILABLE", "FREE"].includes(w[usable(w)]?.state);
  const wilaya = table.find((w) => w.code === "16" && known(w)) || table.find(known) || table[0];
  const commune = regionsFor(await Wilaya.distinct("agencyId")).find(([code]) => code === wilaya?.code)?.[2]?.[0]?.[1] || "Centre";
  const f = settings.fields;
  const shown = (name) => f[name] && f[name] !== "HIDDEN";
  const method = wilaya ? usable(wilaya) : "home";
  const ships = capabilities.shipping && chosen.some((p) => p.ships);
  const shipping = ships ? { wilayaCode: wilaya?.code || "16", commune, method, ...(shown("address") ? { address: "12 Example Street" } : {}) } : undefined;
  const customer = {
    name: "Test Customer", phone: PHONES[ctx.found.country] || PHONES.DZ,
    ...(shown("shop") ? { shop: "Example Shop" } : {}), ...(shown("email") ? { email: "customer@example.com" } : {}),
  };
  const custom = Object.fromEntries((f.custom || []).map((c) => [c.key, c.type === "NUMBER" ? 1 : c.type === "BOOLEAN" ? true : c.type === "SELECT" ? c.options[0] : "Example"]));
  const extra = { ...(shown("notes") ? { notes: "Example note" } : {}), ...(Object.keys(custom).length ? { fields: custom } : {}) };
  const visit = {
    consent: true,
    attribution: { utm_source: "facebook", utm_campaign: "example", eventSourceUrl: ctx.landing?.external?.url || ctx.page.url },
    client: { ip: "203.0.113.10", userAgent: "Mozilla/5.0 (example)" },
  };
  let expected = {};
  try {
    const plan = await priceRequest({ page: ctx.page, external: settings, business: ctx.brandCode }, { items, shipping });
    if (!plan.problems.length) expected = { expected: { items: plan.itemsTotal, shipping: plan.shippingKnown ? plan.shippingFee : null, total: plan.total } };
  } catch {
    /* an incomplete configuration still documents its requests */
  }
  const order = { items, customer, ...(shipping ? { shipping } : {}), ...extra, ...expected, ...visit };
  const lead = { product: items[0].key, quantity: items[0].quantity, customer, ...extra, ...visit };
  const sync = {
    externalOrderId: "WEB-10001", items, customer, ...(shipping ? { shipping } : {}), ...extra,
    payment: { status: "PAID", amount: expected.expected?.total ?? 1000, currency: ctx.currency, method: "CIB", reference: "PSP-EXAMPLE-1", paidAt: "2026-01-15T10:30:00Z" },
    ...visit,
  };
  const quote = { items, ...(shipping ? { shipping: { wilayaCode: shipping.wilayaCode, method: shipping.method } } : {}) };
  const code = wilaya?.code || "16";
  // The simulations this page can run, by type of order.
  const simulations = {
    ...(capabilities.orders ? { ORDER: { type: "ORDER", ...order } } : {}),
    ...(capabilities.sync ? { PAID_ORDER: { type: "PAID_ORDER", ...sync } } : {}),
    ...(capabilities.leads ? { LEAD: { type: "LEAD", ...lead } } : {}),
  };
  return {
    product: { params: { key: items[0].key } },
    communes: { params: { code }, query: { method } },
    rate: { params: { wilayaCode: code } },
    desks: { params: { wilayaCode: code }, query: { commune } },
    shippingQuote: { body: { wilayaCode: code, items } },
    checkoutQuote: { body: quote },
    validateOrder: { body: order },
    createOrder: { body: order },
    createLead: { body: lead },
    syncOrder: { body: sync },
    testOrder: { body: Object.values(simulations)[0], simulations },
    events: { body: { events: [{ name: "PageView", newSession: true }, { name: "ViewContent" }], userAgent: "Mozilla/5.0 (example)" } },
    subscriptionActivated: { body: { ...(capabilities.sync ? { externalOrderId: "WEB-10001" } : { reference: "ORD-10001" }), subscriptionId: "SUB-10001", activatedAt: "2026-01-15T10:31:00Z", expiresAt: "2027-01-15T10:31:00Z" } },
  };
}

// ---------------------------------------------------------------------------
// Request schemas, reduced to what this page uses

export function requestSchema(endpoint, ctx) {
  if (!endpoint.body) return null;
  const schema = z.toJSONSchema(endpoint.body, { io: "input", unrepresentable: "any" });
  delete schema.$schema;
  const { settings, capabilities } = ctx;
  const { fields, pricingOwner } = settings;
  const p = schema.properties;
  const require = (node, name, on) => {
    node.required = (node.required || []).filter((r) => r !== name).concat(on ? [name] : []);
    if (!node.required.length) delete node.required;
  };
  const drop = (node, name) => {
    if (!node?.properties) return;
    delete node.properties[name];
    require(node, name, false);
  };
  const apply = (node, name, mode) => (mode === "REQUIRED" ? require(node, name, true) : !mode || mode === "HIDDEN" ? drop(node, name) : null);
  const item = p.items?.items;
  if (item) {
    const keys = ctx.products.filter((x) => x.available).map((x) => x.key);
    if (keys.length) item.properties.key.enum = keys;
    if (pricingOwner === "ERP") drop(item, "unitPrice");
    else require(item, "unitPrice", true);
  }
  if (p.product && capabilities.leads) p.product.enum = ctx.products.filter((x) => x.available).map((x) => x.key);
  if (p.customer?.properties) {
    apply(p.customer, "shop", fields.shop);
    apply(p.customer, "email", fields.email);
  }
  if (p.notes) apply(schema, "notes", fields.notes);
  if (p.fields) {
    if (!fields.custom?.length) drop(schema, "fields");
    else {
      const type = (c) => ({ TEXT: { type: "string", maxLength: 500 }, NUMBER: { type: "number" }, BOOLEAN: { type: "boolean" }, SELECT: { type: "string", enum: [...c.options] } })[c.type];
      const required = fields.custom.filter((c) => c.required).map((c) => c.key);
      p.fields = { type: "object", description: "Additional fields of this page.", properties: Object.fromEntries(fields.custom.map((c) => [c.key, { ...type(c), description: c.label }])), ...(required.length ? { required } : {}) };
      require(schema, "fields", required.length > 0);
    }
  }
  if (p.shipping) {
    if (!capabilities.shipping) drop(schema, "shipping");
    else {
      if (p.shipping.properties.address) apply(p.shipping, "address", fields.address);
      if (!capabilities.desks) drop(p.shipping, "deskId");
      if (pricingOwner !== "EXTERNAL") drop(p.shipping, "fee");
      const methods = ["home", "desk"].filter((m) => settings.shipping[m] !== false);
      p.shipping.properties.method.enum = methods;
      if (!methods.includes("home")) delete p.shipping.properties.method.default;
      require(p.shipping, "method", !methods.includes("home"));
      const allShip = ctx.products.filter((x) => x.available).every((x) => x.requiresShipping);
      require(schema, "shipping", allShip && ["checkoutQuote", "validateOrder", "createOrder"].includes(endpoint.id));
    }
  }
  if (endpoint.id === "testOrder") {
    p.type.enum = [capabilities.orders && "ORDER", capabilities.sync && "PAID_ORDER", capabilities.leads && "LEAD"].filter(Boolean);
    schema.description = "type, plus every field of the matching endpoint (orders, orders/sync or leads).";
  }
  return schema;
}

// Flat list of fields for a table.
export function fieldRows(schema, prefix = "", parentRequired = true) {
  if (!schema?.properties) return [];
  return Object.entries(schema.properties).flatMap(([name, node]) => {
    const list = node.type === "array";
    const path = `${prefix}${name}${list ? "[]" : ""}`;
    const inner = list ? node.items : node;
    const required = Boolean(schema.required?.includes(name));
    const choice = node.enum || node.anyOf?.map((a) => a.const ?? a.type).filter((v) => v !== "");
    const type = list ? "list" : node.type || [...new Set((node.anyOf || []).map((a) => a.type))].join(" or ") || "any";
    const limits = [
      node.enum && `One of: ${choice.join(", ")}`, node.default !== undefined && node.default !== "" && typeof node.default !== "object" && `Default: ${node.default}`,
      node.maxLength && `Max ${node.maxLength} characters`, node.minItems && node.maxItems && `${node.minItems} to ${node.maxItems} entries`, node.format && node.format,
    ].filter(Boolean).join(". ");
    return [
      { path, type, required, conditional: required && !parentRequired, description: node.description || "", limits },
      ...fieldRows(inner?.properties ? inner : null, `${path}.`, parentRequired && required),
    ];
  });
}

// ---------------------------------------------------------------------------
// Documentation model

const EXAMPLE_ERROR = {
  code: "INTAKE_INVALID",
  errors: { phone: "phone" },
  details: [{ field: "phone", code: "phone", message: "Enter a valid Algerian mobile number (05, 06 or 07; 10 digits).", path: "customer.phone" }],
  message: "Invalid order request.",
};
const shorten = (value, depth = 0) =>
  Array.isArray(value) ? (typeof value[0] === "object" && value.length > 2 && depth > 0 ? value.slice(0, 2) : value).map((v) => shorten(v, depth + 1))
  : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, ["products", "fields"].includes(k) ? v : shorten(v, depth + 1)]))
  : value;

export const REQUEST_HEADERS = Object.freeze([
  { name: "X-Logix-Page", description: "Landing page ID (LOGIX_ERP_PAGE_ID)." },
  { name: "X-Logix-Timestamp", description: `Current Unix time in seconds. Accepted for ${SIGNATURE_WINDOW_S / 60} minutes.` },
  { name: "X-Logix-Signature", description: "Hex HMAC-SHA256 of the canonical string, with the page secret." },
]);

export function documentationModel(ctx) {
  return withOrganization(ctx.found.workspace.organizationId, async () => {
    const requests = await exampleRequests(ctx);
    const endpoints = [];
    for (const e of applicableEndpoints(ctx.capabilities)) {
      const request = { params: {}, query: {}, ...(requests[e.id] || {}) };
      const path = e.path.replace(/:(\w+)/g, (_, name) => encodeURIComponent(request.params[name] ?? name));
      const query = new URLSearchParams(request.query).toString();
      const schema = requestSchema(e, ctx);
      let response = null;
      try {
        response = shorten(await exampleResponse(e.id, ctx, request));
      } catch {
        /* the page is not fully configured: no example rather than a false one */
      }
      endpoints.push({
        id: e.id, group: e.group, title: e.title, purpose: e.purpose, method: e.method,
        path: API_PATH + e.path, url: apiBaseUrl() + e.path, exampleUrl: apiBaseUrl() + path + (query ? `?${query}` : ""),
        headers: [...REQUEST_HEADERS, ...(e.body ? [{ name: "Content-Type", description: "application/json" }] : []), ...(e.idempotency ? [{ name: "Idempotency-Key", description: "UUID of the checkout attempt. The same key never creates two orders." }] : [])],
        params: e.params.map((x) => ({ ...x, required: true, example: request.params[x.name] })), query: e.query.map((x) => ({ ...x, example: request.query[x.name] ?? x.example })),
        schema, fields: fieldRows(schema), live: Boolean(e.live), changes: Boolean(e.changes), testable: !e.changes,
        request: request.body || null, successStatus: e.successStatus, response,
        errors: e.errors.map((code) => ({ code, status: ERRORS[code][0], message: ERRORS[code][1], fix: ERRORS[code][2] })),
        errorExample: e.errors.includes("INTAKE_INVALID") ? EXAMPLE_ERROR : null,
        snippets: Object.fromEntries(Object.keys(SNIPPET_LANGUAGES).map((lang) => [lang, snippet(lang, { method: e.method, path: API_PATH + path, query, body: request.body, idempotency: e.idempotency })])),
      });
    }
    return {
      title: `${ctx.landing.name}: ERP integration`, version: API_VERSION, configurationVersion: ctx.landing.external?.version || 1,
      origin: apiOrigin(), baseUrl: apiBaseUrl(), pageId: String(ctx.page._id), pageName: ctx.landing.name, pageUrl: ctx.landing.external?.url || "",
      organization: ctx.organization.name, brand: ctx.brand.name, currency: ctx.currency,
      authentication: {
        method: "HMAC-SHA256 signed requests",
        canonical: "{timestamp}.{METHOD}.{path}.{sha256 hex of the body}",
        notes: [
          "path is the full path after the host, for example /api/intake/v1/config. It does not include the query string.",
          "Hash the exact bytes you send. For a request without a body, hash an empty string.",
          "Sign on your server only. The secret must never reach a browser, a public environment variable or a repository.",
        ],
      },
      languages: SNIPPET_LANGUAGES, endpoints,
    };
  });
}

// ---------------------------------------------------------------------------
// Exports

const cell = (text) => String(text ?? "").replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");
const json = (value) => JSON.stringify(value, null, 2);
// Names and descriptions typed by people must not close a code block.
const fenced = (value) => json(value).replace(/`/g, "\\u0060");

export function endpointMarkdown(e, { snippets = true, level = "###" } = {}) {
  const out = [`${level} ${e.title}`, "", `\`${e.method} ${e.url}\``, "", e.purpose, ""];
  const table = (title, head, rows) => rows.length && out.push(`**${title}**`, "", `| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`), "");
  table("Headers", ["Name", "Description"], e.headers.map((h) => [`\`${h.name}\``, h.description]));
  table("Path parameters", ["Name", "Description"], e.params.map((p) => [`\`${p.name}\``, p.description]));
  table("Query parameters", ["Name", "Required", "Description"], e.query.map((p) => [`\`${p.name}\``, p.required ? "Yes" : "No", p.description]));
  table("Body", ["Field", "Type", "Required", "Description"], e.fields.map((f) => [`\`${f.path}\``, f.type, f.required ? (f.conditional ? "With its parent" : "Yes") : "No", [f.description, f.limits].filter(Boolean).join(" ").replace(/`/g, "'")]));
  if (e.request) out.push("**Example request**", "", "```json", fenced(e.request), "```", "");
  if (e.response) out.push(`**Example response (${e.successStatus})**`, "", "```json", fenced(e.response), "```", "");
  table("Errors", ["HTTP", "Code", "Meaning", "What to do"], e.errors.map((x) => [x.status, `\`${x.code}\``, x.message, x.fix]));
  if (snippets) for (const [lang, code] of Object.entries(e.snippets)) out.push(`**${SNIPPET_LANGUAGES[lang].label}**`, "", "```" + SNIPPET_LANGUAGES[lang].fence, code, "```", "");
  return out.join("\n");
}

export function markdownOf(model) {
  const groups = [...new Set(model.endpoints.map((e) => e.group))];
  return [
    `# ${model.title.replace(/[\r\n#`]+/g, " ")}`, "",
    `Organization: ${model.organization}. Brand: ${model.brand}. API ${model.version}.`, "",
    "## Connection", "", `- API base URL: \`${model.baseUrl}\``, `- Landing page ID: \`${model.pageId}\``, `- Currency: ${model.currency}`, "",
    "```bash", `LOGIX_ERP_URL=${model.origin}`, `LOGIX_ERP_PAGE_ID=${model.pageId}`, "LOGIX_ERP_PAGE_SECRET=YOUR_PRIVATE_SECRET", "```", "",
    "## Authentication", "", `${model.authentication.method}. Canonical string:`, "", "```", model.authentication.canonical, "```", "",
    ...model.authentication.notes.map((n) => `- ${n}`), "",
    ...groups.flatMap((g) => [`## ${g}`, "", ...model.endpoints.filter((e) => e.group === g).map((e) => endpointMarkdown(e))]),
  ].join("\n");
}

const schemaOf = (value) =>
  value === null ? {} : Array.isArray(value) ? { type: "array", items: value.length ? schemaOf(value[0]) : {} }
  : typeof value === "object" ? { type: "object", properties: Object.fromEntries(Object.entries(value).map(([k, v]) => [k, schemaOf(v)])) }
  : { type: typeof value };

export function openApiOf(model) {
  const paths = {};
  for (const e of model.endpoints) {
    const path = e.path.replace(/:(\w+)/g, "{$1}");
    const byStatus = {};
    for (const x of e.errors) (byStatus[x.status] ??= []).push(x);
    (paths[path] ??= {})[e.method.toLowerCase()] = {
      operationId: e.id, tags: [e.group], summary: e.title, description: e.purpose,
      parameters: [
        ...e.params.map((p) => ({ name: p.name, in: "path", required: true, description: p.description, schema: { type: "string" }, example: p.example })),
        ...e.query.map((p) => ({ name: p.name, in: "query", required: Boolean(p.required), description: p.description, schema: { type: "string" }, example: p.example })),
        ...(e.headers.some((h) => h.name === "Idempotency-Key") ? [{ name: "Idempotency-Key", in: "header", required: true, schema: { type: "string", format: "uuid" } }] : []),
      ],
      ...(e.schema ? { requestBody: { required: true, content: { "application/json": { schema: e.schema, example: e.request } } } } : {}),
      responses: {
        [e.successStatus]: { description: "Success", ...(e.response ? { content: { "application/json": { schema: schemaOf(e.response), example: e.response } } } : {}) },
        ...Object.fromEntries(Object.entries(byStatus).map(([status, list]) => [status, {
          description: list.map((x) => `${x.code}: ${x.message}`).join(" "),
          content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
        }])),
      },
    };
  }
  const header = (name, description) => ({ type: "apiKey", in: "header", name, description });
  return {
    openapi: "3.1.0",
    info: { title: model.title, version: model.version, description: `${model.authentication.method}. Canonical string: ${model.authentication.canonical}. ${model.authentication.notes.join(" ")}` },
    servers: [{ url: model.origin }],
    security: [{ page: [], timestamp: [], signature: [] }],
    tags: [...new Set(model.endpoints.map((e) => e.group))].map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: Object.fromEntries(REQUEST_HEADERS.map((h, i) => [["page", "timestamp", "signature"][i], header(h.name, h.description)])),
      schemas: {
        Error: {
          type: "object", required: ["code"],
          properties: {
            code: { type: "string" }, message: { type: "string" }, errors: { type: "object", additionalProperties: { type: "string" } },
            details: { type: "array", items: { type: "object", properties: { field: { type: "string" }, code: { type: "string" }, message: { type: "string" }, path: { type: "string" } } } },
            quote: { type: "object" },
          },
        },
      },
    },
  };
}

// Requests are signed by a pre-request script, so the collection works after
// setting the secret variable. The secret itself is never exported.
export function postmanOf(model) {
  const script = [
    "const body = pm.request.body && pm.request.body.raw ? pm.variables.replaceIn(pm.request.body.raw) : '';",
    "const timestamp = Math.floor(Date.now() / 1000).toString();",
    "const path = '/' + pm.request.url.path.map((part) => pm.variables.replaceIn(part)).join('/');",
    "const canonical = [timestamp, pm.request.method, path, CryptoJS.SHA256(body).toString()].join('.');",
    "if (pm.request.body) pm.request.body.update(body);",
    "pm.request.headers.upsert({ key: 'X-Logix-Page', value: pm.variables.get('pageId') });",
    "pm.request.headers.upsert({ key: 'X-Logix-Timestamp', value: timestamp });",
    "pm.request.headers.upsert({ key: 'X-Logix-Signature', value: CryptoJS.HmacSHA256(canonical, pm.variables.get('pageSecret')).toString() });",
  ];
  const item = (e) => {
    const url = new URL(e.exampleUrl);
    return {
      name: e.title,
      request: {
        method: e.method, description: e.purpose,
        header: [...(e.request ? [{ key: "Content-Type", value: "application/json" }] : []), ...(e.headers.some((h) => h.name === "Idempotency-Key") ? [{ key: "Idempotency-Key", value: "{{$guid}}" }] : [])],
        url: { raw: "{{baseUrl}}" + url.pathname + url.search, host: ["{{baseUrl}}"], path: url.pathname.slice(1).split("/"), query: [...url.searchParams].map(([key, value]) => ({ key, value })) },
        ...(e.request ? { body: { mode: "raw", raw: json(e.request), options: { raw: { language: "json" } } } } : {}),
      },
      response: e.response ? [{ name: "Success", status: "OK", code: e.successStatus, header: [{ key: "Content-Type", value: "application/json" }], body: json(e.response) }] : [],
    };
  };
  return {
    info: { name: model.title, schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
    variable: [{ key: "baseUrl", value: model.origin }, { key: "pageId", value: model.pageId }, { key: "pageSecret", value: "" }],
    event: [{ listen: "prerequest", script: { type: "text/javascript", exec: script } }],
    item: [...new Set(model.endpoints.map((e) => e.group))].map((name) => ({ name, item: model.endpoints.filter((e) => e.group === name).map(item) })),
  };
}
export const isTestable = (id) => Boolean(endpointById[id] && !endpointById[id].changes);
