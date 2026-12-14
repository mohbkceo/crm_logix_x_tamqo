import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { withOrganization, runUnscoped } from "../../core/tenancy/context.js";
import { Brand } from "../../core/tenancy/models.js";
import { AppError, assert } from "../../errors.js";
import { aiCredentialsFor, assertWithinLimit } from "../ai/service.js";
import { editImage, generateImage, OpenAIError } from "../ai/openai.js";
import { estimateCost, recordedCost } from "../ai/pricing.js";
import { LandingAsset, LandingGeneration, LandingPage } from "./models.js";
import { buildRequest, MAX_REFERENCE_IMAGES } from "./prompt.js";
import { readAsset, storeImage } from "./assetStore.js";
import { DEVICES, DEVICE_KEYS, SECTION_KEYS } from "../../../../shared/landingStudio.js";

// Responsive variants stored with each composition.
export const VARIANT_WIDTHS = { DESKTOP: [1024], MOBILE: [640] };
const LOCK_GRACE_MS = 120000;
const CONCURRENCY = Math.max(1, Number(process.env.LANDING_GENERATION_CONCURRENCY) || 3);
// How long a section waiting for its batch's Hero is put back in the queue.
const DEPENDENCY_DELAY_MS = Number(process.env.LANDING_DEPENDENCY_DELAY_MS ?? 4000);

// Clients that are allowed to call OpenAI (tests replace them).
export const providers = { generateImage, editImage };

const approvedHero = async (page, device) => {
  const id = page.sections.find((s) => s.key === "hero")?.approved?.[device];
  return id ? LandingGeneration.findOne({ _id: id, status: "COMPLETED" }).lean() : null;
};
const brandName = async (code) => (await Brand.findOne({ code }).select("name").lean())?.name || code;

// Exactly what a generation would use now (editor "Inputs used" panel).
export async function previewRequest(page, sectionKey, device) {
  const hero = await approvedHero(page, device);
  return buildRequest(page, sectionKey, device, { hero, brandName: await brandName(page.brandCode) });
}

// Creates generation jobs. Nothing is sent to OpenAI here: the worker picks
// the jobs up, so generation continues if the editor is closed.
export async function enqueueGenerations(page, { sections, devices = DEVICE_KEYS, actor, confirmEstimateUsd, dryRun = false } = {}) {
  assert(page.kind === "STUDIO", "Built-in pages keep their existing visuals.", 409);
  assert(page.status !== "ARCHIVED", "Restore the page before generating.", 409);
  const keys = (sections?.length ? sections : page.sections.filter((s) => s.enabled).map((s) => s.key)).filter((k) =>
    SECTION_KEYS.includes(k),
  );
  assert(keys.length, "Choose at least one enabled section.");
  for (const key of keys) assert(page.sections.find((s) => s.key === key)?.enabled, `Enable the ${key} section before generating it.`);
  assert(devices.length && devices.every((d) => DEVICE_KEYS.includes(d)), "Choose desktop and/or mobile.");
  const { config } = await aiCredentialsFor(page.brandCode);
  const busy = await LandingGeneration.find({
    landingPageId: page._id,
    sectionKey: { $in: keys },
    device: { $in: devices },
    status: { $in: ["PENDING", "GENERATING"] },
  })
    .select("sectionKey device")
    .lean();
  assert(!busy.length, `A generation is already running for ${busy.map((b) => `${b.sectionKey} (${b.device.toLowerCase()})`).join(", ")}.`, 409);

  const name = await brandName(page.brandCode);
  const batchId = randomUUID();
  const jobs = [];
  // The Hero goes first so the other sections can use it as style reference.
  const ordered = [...keys].sort((a, b) => (a === "hero" ? -1 : b === "hero" ? 1 : 0));
  for (const device of devices) {
    const hero = await approvedHero(page, device);
    let heroJob = null;
    for (const key of ordered) {
      const { manifest, prompt, referenceAssetIds } = await buildRequest(page, key, device, { hero, brandName: name });
      const section = page.sections.find((s) => s.key === key);
      // In a batch that regenerates the Hero, the other sections wait for the
      // new Hero and use it (if they allow the reference).
      const waitForHero = Boolean(heroJob && key !== "hero" && section.useHeroReference);
      const references = referenceAssetIds.length + (waitForHero && !manifest.heroReference ? 1 : 0);
      assert(
        references <= MAX_REFERENCE_IMAGES,
        `The ${key} section uses ${references} reference images; the maximum is ${MAX_REFERENCE_IMAGES}. Exclude some images for this section.`,
      );
      jobs.push({
        landingPageId: page._id,
        brandCode: page.brandCode,
        sectionKey: key,
        device,
        mode: "GENERATE",
        status: "PENDING",
        prompt,
        manifest: waitForHero ? { ...manifest, heroReference: null, heroReferenceNote: "Waiting for the new Hero of this batch." } : manifest,
        model: config.model,
        quality: config.quality,
        size: DEVICES[device].size,
        requestedBy: actor,
        batchId,
        dependsOn: waitForHero ? "HERO" : undefined,
        cost: { estimatedUsd: estimateCost({ model: config.model, quality: config.quality, size: DEVICES[device].size, referenceImages: references }), basis: "LIST_PRICE_ESTIMATE" },
      });
      if (key === "hero") heroJob = jobs.at(-1);
    }
  }
  const estimate = round(jobs.reduce((sum, j) => sum + (j.cost.estimatedUsd || 0), 0));
  if (dryRun)
    return {
      estimateUsd: estimate,
      images: jobs.length,
      model: config.model,
      quality: config.quality,
      limitUsd: config.monthlyLimitUsd ?? null,
      jobs: jobs.map((j) => ({ sectionKey: j.sectionKey, device: j.device, estimatedUsd: j.cost.estimatedUsd, heroReference: Boolean(j.manifest.heroReference || j.dependsOn), images: j.manifest.imageInputs.length, texts: j.manifest.textInputs.length })),
    };
  if (confirmEstimateUsd !== undefined)
    assert(confirmEstimateUsd + 0.0001 >= estimate, "The cost estimate changed. Review it and confirm again.", 409);
  await assertWithinLimit(config, estimate);
  const created = await insertJobs(jobs);
  wakeWorker();
  return { batchId, jobs: created, estimateUsd: estimate };
}
const round = (v) => Math.round(v * 10000) / 10000;

async function insertJobs(jobs) {
  const created = [];
  const heroByDevice = {};
  for (const job of jobs) {
    const dependsOn = job.dependsOn === "HERO" ? heroByDevice[job.device] : undefined;
    const [doc] = await LandingGeneration.create([{ ...job, dependsOn }]);
    if (job.sectionKey === "hero") heroByDevice[job.device] = doc._id;
    created.push(doc.toObject());
  }
  return created;
}

// Edit an existing composition with additional instructions.
export async function enqueueEdit(page, generation, { instructions, actor }) {
  assert(generation.status === "COMPLETED" && generation.assetId, "Only a completed image can be edited.", 409);
  assert(String(instructions || "").trim().length >= 3, "Describe the change to make.");
  const { config } = await aiCredentialsFor(page.brandCode);
  const running = await LandingGeneration.exists({
    landingPageId: page._id,
    sectionKey: generation.sectionKey,
    device: generation.device,
    status: { $in: ["PENDING", "GENERATING"] },
  });
  assert(!running, "A generation is already running for this section and device.", 409);
  const { manifest, prompt } = await buildRequest(page, generation.sectionKey, generation.device, {
    mode: "EDIT",
    editInstructions: instructions,
    brandName: await brandName(page.brandCode),
  });
  const estimatedUsd = estimateCost({ model: config.model, quality: config.quality, size: generation.size, referenceImages: 1 });
  await assertWithinLimit(config, estimatedUsd);
  const [job] = await LandingGeneration.create([
    {
      landingPageId: page._id,
      brandCode: page.brandCode,
      sectionKey: generation.sectionKey,
      device: generation.device,
      mode: "EDIT",
      prompt,
      manifest: { ...manifest, editOf: { generationId: String(generation._id), assetId: String(generation.assetId) } },
      model: config.model,
      quality: config.quality,
      size: generation.size || DEVICES[generation.device].size,
      parentGenerationId: generation._id,
      editInstructions: String(instructions).trim().slice(0, 2000),
      requestedBy: actor,
      batchId: randomUUID(),
      cost: { estimatedUsd, basis: "LIST_PRICE_ESTIMATE" },
    },
  ]);
  wakeWorker();
  return job.toObject();
}

// Explicit retry of a failed job: a new job with the same request. Never
// automatic, so an ambiguous failure is never paid twice without a decision.
export async function retryGeneration(page, failed, { actor }) {
  assert(failed.status === "FAILED" || failed.status === "CANCELLED", "Only failed generations can be retried.", 409);
  if (failed.mode === "EDIT") {
    const parent = await LandingGeneration.findOne({ _id: failed.parentGenerationId, landingPageId: page._id }).lean();
    assert(parent, "The edited image no longer exists.", 409);
    return enqueueEdit(page, parent, { instructions: failed.editInstructions, actor });
  }
  const result = await enqueueGenerations(page, { sections: [failed.sectionKey], devices: [failed.device], actor });
  return result.jobs[0];
}

// Manual replacement: an uploaded image becomes the approved composition.
export async function uploadComposition(page, sectionKey, device, file, actor) {
  assert(SECTION_KEYS.includes(sectionKey) && DEVICE_KEYS.includes(device), "Unknown section or device.", 404);
  assert(file?.buffer, "Choose an image.");
  const asset = await storeImage(file.buffer, {
    purpose: "UPLOAD",
    visibility: "PUBLIC",
    landingPageId: page._id,
    brandCode: page.brandCode,
    actor,
    originalName: file.originalname,
    variantWidths: VARIANT_WIDTHS[device],
  });
  const [generation] = await LandingGeneration.create([
    {
      landingPageId: page._id,
      brandCode: page.brandCode,
      sectionKey,
      device,
      mode: "UPLOAD",
      status: "COMPLETED",
      manifest: { uploaded: true, originalName: asset.originalName, textInputs: [], imageInputs: [] },
      size: `${asset.width}x${asset.height}`,
      requestedBy: actor,
      completedAt: new Date(),
      assetId: asset._id,
    },
  ]);
  return generation.toObject();
}

// ---------------------------------------------------------------------------
// Worker

async function claim(now = new Date()) {
  return runUnscoped(() =>
    LandingGeneration.findOneAndUpdate(
      { status: "PENDING", notBefore: { $lte: now } },
      { $set: { status: "GENERATING", lockToken: randomUUID(), lockedUntil: new Date(+now + 360000 + LOCK_GRACE_MS), startedAt: now } },
      { sort: { createdAt: 1 }, new: true },
    ).lean(),
  );
}
const fenced = (job) => ({ _id: job._id, lockToken: job.lockToken, status: "GENERATING" });
async function finish(job, $set) {
  return LandingGeneration.updateOne(fenced(job), { $set: { ...$set }, $unset: { lockToken: 1, lockedUntil: 1 } });
}

// A job whose worker stopped while it was talking to OpenAI: its result is
// unknown and it may have been billed. It fails visibly and waits for a
// person to retry it.
export async function sweepInterrupted(now = new Date()) {
  return runUnscoped(() =>
    LandingGeneration.updateMany(
      { status: "GENERATING", lockedUntil: { $lte: now } },
      {
        $set: {
          status: "FAILED",
          completedAt: now,
          error: {
            code: "INTERRUPTED",
            ambiguous: true,
            message: "The generation was interrupted. OpenAI may have produced and billed the image. Retry only if you need it.",
          },
        },
        $unset: { lockToken: 1, lockedUntil: 1 },
      },
    ),
  );
}

async function waitOrReleaseForHero(job) {
  if (!job.dependsOn) return { proceed: true };
  const hero = await LandingGeneration.findById(job.dependsOn).lean();
  if (hero && ["PENDING", "GENERATING"].includes(hero.status)) {
    await LandingGeneration.updateOne(fenced(job), {
      $set: { status: "PENDING", notBefore: new Date(Date.now() + DEPENDENCY_DELAY_MS) },
      $unset: { lockToken: 1, lockedUntil: 1, startedAt: 1 },
    });
    return { proceed: false };
  }
  return { proceed: true, hero: hero?.status === "COMPLETED" ? hero : null };
}

export async function processGeneration(job) {
  const dependency = await waitOrReleaseForHero(job);
  if (!dependency.proceed) return "WAITING";
  const page = await LandingPage.findById(job.landingPageId).lean();
  if (!page) return finish(job, { status: "CANCELLED", completedAt: new Date(), error: { code: "PAGE_REMOVED", message: "The landing page no longer exists." } });

  let manifest = job.manifest || {};
  let prompt = job.prompt;
  if (job.dependsOn) {
    // Rebuilt with the Hero produced in this batch (exclusions re-checked).
    const rebuilt = await buildRequest(page, job.sectionKey, job.device, { hero: dependency.hero, brandName: await brandName(page.brandCode) });
    manifest = rebuilt.manifest;
    prompt = rebuilt.prompt;
    await LandingGeneration.updateOne(fenced(job), { $set: { manifest, prompt } });
  }

  let credentials;
  try {
    credentials = await aiCredentialsFor(job.brandCode);
  } catch (error) {
    return finish(job, { status: "FAILED", completedAt: new Date(), error: { code: error.code || "AI_NOT_CONFIGURED", message: error.message, ambiguous: false } });
  }

  let references;
  try {
    const ids = [
      ...(job.mode === "EDIT" ? [manifest.editOf?.assetId] : []),
      ...(manifest.heroReference ? [manifest.heroReference.assetId] : []),
      ...(job.mode === "EDIT" ? [] : (manifest.imageInputs || []).map((i) => i.assetId)),
    ].filter(Boolean);
    const assets = await LandingAsset.find({ _id: { $in: ids } }).lean();
    references = [];
    for (const id of ids) {
      const asset = assets.find((a) => String(a._id) === String(id));
      if (!asset) throw new AppError("A reference image no longer exists. Review the section inputs.", 409, "REFERENCE_MISSING");
      references.push({ buffer: await readAsset(asset), mime: asset.mime, filename: `reference-${references.length + 1}.webp` });
    }
  } catch (error) {
    return finish(job, { status: "FAILED", completedAt: new Date(), error: { code: error.code || "REFERENCE_UNAVAILABLE", message: error.message, ambiguous: false } });
  }

  let output;
  try {
    const request = { model: job.model, prompt, size: job.size, quality: job.quality };
    output = references.length
      ? await providers.editImage(credentials.key, { ...request, images: references })
      : await providers.generateImage(credentials.key, request);
  } catch (error) {
    const known = error instanceof OpenAIError;
    return finish(job, {
      status: "FAILED",
      completedAt: new Date(),
      providerRequestId: error.requestId,
      error: {
        code: known ? error.code : "GENERATION_ERROR",
        message: known ? error.message : "The image could not be generated.",
        ambiguous: known ? error.ambiguous : true,
      },
    });
  }

  const usage = output.usage;
  const recordedUsd = recordedCost(job.model, usage);
  try {
    const asset = await storeImage(output.buffer, {
      purpose: "GENERATED",
      visibility: "PUBLIC",
      landingPageId: job.landingPageId,
      brandCode: job.brandCode,
      actor: job.requestedBy,
      variantWidths: VARIANT_WIDTHS[job.device],
    });
    await finish(job, {
      status: "COMPLETED",
      completedAt: new Date(),
      assetId: asset._id,
      usage,
      providerRequestId: output.requestId,
      "cost.recordedUsd": recordedUsd,
      error: null,
    });
    return "COMPLETED";
  } catch {
    return finish(job, {
      status: "FAILED",
      completedAt: new Date(),
      usage,
      providerRequestId: output.requestId,
      "cost.recordedUsd": recordedUsd,
      error: { code: "STORAGE_FAILED", ambiguous: false, message: "OpenAI produced the image (and billed it) but it could not be stored. Check image storage, then retry." },
    });
  }
}

let running = 0;
let timer = null;
let stopped = true;
export async function runGenerationBatch({ limit = CONCURRENCY } = {}) {
  await sweepInterrupted();
  const tasks = [];
  for (let i = 0; i < limit; i++) {
    const job = await claim();
    if (!job) break;
    tasks.push(withOrganization(job.organizationId, () => processGeneration(job)).catch((error) => {
      console.error("[LANDING] Generation worker error", String(job._id), error?.name);
      return finish(job, { status: "FAILED", completedAt: new Date(), error: { code: "WORKER_ERROR", ambiguous: true, message: "The generation stopped unexpectedly. It may have been billed." } });
    }));
  }
  await Promise.all(tasks);
  return tasks.length;
}

async function tick() {
  timer = null;
  if (stopped || running) return;
  running = 1;
  let processed = 0;
  try {
    if (mongoose.connection.readyState === 1) processed = await runGenerationBatch();
  } catch (error) {
    console.error("[LANDING] Generation tick failed", error?.name);
  } finally {
    running = 0;
  }
  if (!stopped) timer = setTimeout(tick, processed ? 500 : 5000);
}
export function wakeWorker() {
  if (stopped || running) return;
  clearTimeout(timer);
  timer = setTimeout(tick, 50);
}
export function startGenerationWorker() {
  stopped = false;
  timer = setTimeout(tick, 2000);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
