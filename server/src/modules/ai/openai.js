// Direct client for the official OpenAI API (images). No SDK and no
// intermediary: requests go to api.openai.com with the brand's own key. The
// key is sent only in the Authorization header and is never logged, stored in
// a job, returned to a browser or included in a prompt.
const BASE = "https://api.openai.com/v1";
const GENERATION_TIMEOUT_MS = Number(process.env.OPENAI_IMAGE_TIMEOUT_MS) || 300000;

export class OpenAIError extends Error {
  constructor(message, { code = "OPENAI_ERROR", status = 0, ambiguous = false, requestId } = {}) {
    super(message);
    this.name = "OpenAIError";
    this.code = code;
    this.status = status;
    // True when OpenAI may have processed (and billed) the request although
    // no result was received. Such a request is never repeated automatically.
    this.ambiguous = ambiguous;
    this.requestId = requestId;
  }
}

export const redact = (text) =>
  String(text || "")
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, "sk-[redacted]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [redacted]")
    .slice(0, 500);

export const keyHint = (key) => `…${String(key).slice(-4)}`;
export const looksLikeOpenAIKey = (key) => /^sk-[A-Za-z0-9_-]{20,}$/.test(String(key || "").trim());

function failure(status, payload, requestId) {
  const e = payload?.error || {};
  const message = redact(e.message || `OpenAI returned HTTP ${status}.`);
  if (status === 401) return new OpenAIError("The OpenAI API key is invalid or revoked.", { code: "INVALID_KEY", status, requestId });
  if (status === 403)
    return new OpenAIError(`OpenAI refused the request: ${message}`, { code: "FORBIDDEN", status, requestId });
  if (status === 429)
    return e.code === "insufficient_quota" || e.type === "insufficient_quota"
      ? new OpenAIError("The OpenAI account has no remaining quota or credit.", { code: "QUOTA", status, requestId })
      : new OpenAIError("OpenAI rate limit reached. Wait a moment, then retry.", { code: "RATE_LIMIT", status, requestId });
  if (status === 400 && /moderation|safety/i.test(`${e.code} ${e.message}`))
    return new OpenAIError("OpenAI's safety system rejected this request. Adjust the inputs or instructions.", { code: "MODERATION", status, requestId });
  if (status >= 500)
    return new OpenAIError(`OpenAI had an internal error (${status}). The request may have been processed.`, { code: "PROVIDER_ERROR", status, ambiguous: true, requestId });
  return new OpenAIError(`OpenAI rejected the request: ${message}`, { code: "REJECTED", status, requestId });
}

async function call(key, path, { method = "GET", body, json, timeout = 15000, fetchImpl = fetch } = {}) {
  let response, payload;
  try {
    response = await fetchImpl(`${BASE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, ...(json ? { "Content-Type": "application/json" } : {}) },
      body: json ? JSON.stringify(json) : body,
      signal: AbortSignal.timeout(timeout),
      redirect: "error",
    });
    payload = await response.json().catch(() => null);
  } catch (error) {
    // After the request left the server, the outcome is unknown.
    const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
    throw new OpenAIError(
      timedOut
        ? "OpenAI did not answer in time. The image may still have been generated and billed."
        : "OpenAI could not be reached. The request may not have been sent.",
      { code: timedOut ? "TIMEOUT" : "NETWORK", ambiguous: method !== "GET" },
    );
  }
  const requestId = response.headers?.get?.("x-request-id") || undefined;
  if (!response.ok) throw failure(response.status, payload, requestId);
  return { payload, requestId };
}

// Connection test: lists the models the key can use. Free of charge.
export async function listImageModels(key, { fetchImpl } = {}) {
  const { payload } = await call(key, "/models", { fetchImpl });
  const ids = (payload?.data || []).map((m) => String(m.id));
  return ids.filter((id) => /^(gpt-image|chatgpt-image)/.test(id)).sort();
}

function result(payload, requestId) {
  const image = payload?.data?.[0]?.b64_json;
  if (typeof image !== "string" || !image)
    throw new OpenAIError("OpenAI answered without an image.", { code: "EMPTY_RESULT", ambiguous: true, requestId });
  const u = payload.usage || {};
  return {
    buffer: Buffer.from(image, "base64"),
    requestId,
    usage: {
      inputTokens: u.input_tokens,
      outputTokens: u.output_tokens,
      textTokens: u.input_tokens_details?.text_tokens,
      imageTokens: u.input_tokens_details?.image_tokens,
      totalTokens: u.total_tokens,
    },
  };
}

// Text-to-image generation.
export async function generateImage(key, { model, prompt, size, quality }, { fetchImpl } = {}) {
  const { payload, requestId } = await call(key, "/images/generations", {
    method: "POST",
    json: { model, prompt, size, quality, n: 1, output_format: "webp", output_compression: 92 },
    timeout: GENERATION_TIMEOUT_MS,
    fetchImpl,
  });
  return result(payload, requestId);
}

// Image generation from reference images (product photos, logo, the Hero
// composition) or an edit of an existing composition.
export async function editImage(key, { model, prompt, size, quality, images }, { fetchImpl } = {}) {
  const form = new FormData();
  form.set("model", model);
  form.set("prompt", prompt);
  form.set("size", size);
  form.set("quality", quality);
  form.set("n", "1");
  form.set("output_format", "webp");
  form.set("output_compression", "92");
  // Preserves product and logo details from the references.
  if (model === "gpt-image-1") form.set("input_fidelity", "high");
  for (const [i, image] of images.entries())
    form.append("image[]", new Blob([image.buffer], { type: image.mime || "image/webp" }), image.filename || `reference-${i + 1}.webp`);
  const { payload, requestId } = await call(key, "/images/edits", {
    method: "POST",
    body: form,
    timeout: GENERATION_TIMEOUT_MS,
    fetchImpl,
  });
  return result(payload, requestId);
}
