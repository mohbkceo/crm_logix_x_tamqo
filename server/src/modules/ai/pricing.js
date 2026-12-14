// Cost estimation for GPT Image requests, in USD.
//
// OpenAI bills image models per token. Each response reports its token usage,
// so the recorded cost is computed from the actual usage of the request with
// the list prices below. The estimate before a request uses OpenAI's published
// output token counts per quality and size. Both are labelled as estimates in
// the interface: the OpenAI billing dashboard stays the authoritative amount.
//
// USD per 1M tokens: text input, image input, image output.
export const RATES = Object.freeze({
  "gpt-image-2.6-sunburst": { text: 5, image: 8, output: 30 },
  "gpt-image-1": { text: 5, image: 10, output: 40 },
  "gpt-image-1.5": { text: 5, image: 8, output: 32 },
  "gpt-image-1-mini": { text: 2, image: 2.5, output: 8 },
});

// Output tokens per image (square / portrait or landscape).
const OUTPUT_TOKENS = {
  low: { square: 272, wide: 408 },
  medium: { square: 1056, wide: 1584 },
  high: { square: 4160, wide: 6240 },
};
// Approximate input: prompt text and each reference image.
const PROMPT_TOKENS = 900;
const REFERENCE_IMAGE_TOKENS = 1300;

const rateFor = (model) => RATES[model] || RATES[String(model).replace(/-\d{4}-\d{2}-\d{2}$/, "")] || null;
const round = (value) => Math.round(value * 10000) / 10000;

export function estimateCost({ model, quality = "medium", size = "1024x1536", referenceImages = 0 }) {
  const rate = rateFor(model);
  if (!rate) return null;
  const shape = size === "1024x1024" ? "square" : "wide";
  const output = OUTPUT_TOKENS[quality]?.[shape] ?? OUTPUT_TOKENS.high.wide;
  return round(
    (PROMPT_TOKENS * rate.text + referenceImages * REFERENCE_IMAGE_TOKENS * rate.image + output * rate.output) / 1e6,
  );
}

// Cost of a completed request from the usage OpenAI returned.
export function recordedCost(model, usage) {
  const rate = rateFor(model);
  if (!rate || !usage) return null;
  const image = usage.imageTokens ?? 0;
  const text = usage.textTokens ?? Math.max(0, (usage.inputTokens ?? 0) - image);
  const output = usage.outputTokens ?? 0;
  if (![text, image, output].every(Number.isFinite)) return null;
  return round((text * rate.text + image * rate.image + output * rate.output) / 1e6);
}
