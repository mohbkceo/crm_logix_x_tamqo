import path from "node:path";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import sharp from "sharp";
import { AppError, assert } from "../../errors.js";
import { activeOrganizationId } from "../../core/tenancy/context.js";
import { cloudinaryConfigured, configuredCloudinary } from "../../services/cloudinaryStorage.js";
import { LandingAsset } from "./models.js";

// Landing page images: uploaded inputs, generated compositions and manual
// replacements. Production uses Cloudinary (backend credentials only);
// without Cloudinary (development, tests) files go to LANDING_ASSET_DIR.
//
// Visibility: compositions shown on public pages are PUBLIC (unguessable
// URLs). Uploaded inputs and brand references are PRIVATE: they are served
// only to authenticated ERP members and sent to OpenAI by the server.
export const assetRoot = () =>
  path.resolve(process.env.LANDING_ASSET_DIR || path.join(import.meta.dirname, "../../../storage/landing-assets"));
const driver = () =>
  cloudinaryConfigured() && process.env.LANDING_ASSET_STORAGE !== "local" ? "CLOUDINARY" : "LOCAL";
export const localKey = /^[a-f0-9-]{36}(?:-\d{2,4})?\.webp$/;
const MAX_BYTES = 12 * 1024 * 1024;
const TYPES = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };

async function normalize(buffer, { maxSide = 2048, quality = 86 } = {}) {
  assert(Buffer.isBuffer(buffer) && buffer.length > 0 && buffer.length <= MAX_BYTES, "Images must be 12 MB or smaller.");
  try {
    const input = sharp(buffer, { limitInputPixels: 40000000, animated: false });
    const meta = await input.metadata();
    assert(TYPES[meta.format], "Upload a JPEG, PNG or WebP image.");
    const full = await input
      .rotate()
      .resize({ width: maxSide, height: maxSide, fit: "inside", withoutEnlargement: true })
      .webp({ quality })
      .toBuffer({ resolveWithObject: true });
    return full;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("Invalid image. Use a JPEG, PNG or WebP up to 40 megapixels.", 400, "INVALID_UPLOAD");
  }
}

async function variant(buffer, width, quality = 82) {
  return sharp(buffer).resize({ width, withoutEnlargement: true }).webp({ quality }).toBuffer({ resolveWithObject: true });
}

async function putLocal(data) {
  const key = `${randomUUID()}.webp`;
  await mkdir(assetRoot(), { recursive: true });
  await writeFile(path.join(assetRoot(), key), data, { flag: "wx" });
  return key;
}
async function putCloudinary(data, { visibility, folder }) {
  const sdk = configuredCloudinary();
  const public_id = `${folder}/${randomUUID()}`;
  const result = await new Promise((resolve, reject) => {
    const stream = sdk.uploader.upload_stream(
      {
        public_id,
        resource_type: "image",
        type: visibility === "PUBLIC" ? "upload" : "authenticated",
        overwrite: false,
        format: "webp",
        timeout: 60000,
      },
      (error, response) => (error ? reject(error) : resolve(response)),
    );
    stream.on("error", reject);
    stream.end(data);
  }).catch(() => {
    throw new AppError("Image storage did not accept the file. Try again.", 502, "MEDIA_UNAVAILABLE");
  });
  assert(result?.public_id === public_id && result.secure_url?.startsWith("https://res.cloudinary.com/"), "Unexpected storage response.", 502);
  return { key: public_id, url: result.secure_url };
}

// Stores one image with its responsive variants and returns the asset.
export async function storeImage(buffer, { purpose, visibility = "PRIVATE", landingPageId, brandCode, actor, originalName, variantWidths = [], maxSide }) {
  const full = await normalize(buffer, { maxSide });
  const sha256 = createHash("sha256").update(full.data).digest("hex");
  const which = driver();
  const organization = String(activeOrganizationId() || "legacy");
  const folder = `logix-crm/landing/${organization}`;
  const put = async (data) => {
    if (which === "LOCAL") {
      const key = await putLocal(data);
      return { key, url: visibility === "PUBLIC" ? `/lp-assets/${key}` : null };
    }
    return putCloudinary(data, { visibility, folder });
  };
  const main = await put(full.data);
  const variants = [];
  for (const width of variantWidths.filter((w) => w < full.info.width)) {
    const v = await variant(full.data, width);
    const stored = await put(v.data);
    variants.push({ width: v.info.width, height: v.info.height, key: stored.key, url: stored.url });
  }
  const asset = await LandingAsset.create({
    landingPageId,
    brandCode,
    purpose,
    driver: which,
    visibility,
    key: main.key,
    url: main.url || "pending",
    mime: "image/webp",
    width: full.info.width,
    height: full.info.height,
    bytes: full.data.length,
    sha256,
    originalName: originalName ? String(originalName).slice(0, 200) : undefined,
    variants,
    createdBy: actor,
  });
  if (!main.url) {
    // Private files are read through the authenticated ERP route.
    asset.url = `/api/landing-pages/assets/${asset._id}`;
    for (const v of asset.variants) v.url = asset.url;
    await asset.save();
  }
  return asset;
}

// The bytes of an asset (to send a reference image to OpenAI, or to serve a
// private image to an ERP member).
export async function readAsset(asset) {
  if (asset.driver === "LOCAL") {
    assert(localKey.test(asset.key), "Invalid asset reference.", 400);
    return readFile(path.join(assetRoot(), asset.key));
  }
  const sdk = configuredCloudinary();
  const url =
    asset.visibility === "PUBLIC"
      ? asset.url
      : sdk.url(asset.key, { secure: true, sign_url: true, type: "authenticated", resource_type: "image", format: "webp" });
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new AppError("The image could not be loaded from storage.", 502, "MEDIA_UNAVAILABLE");
  return Buffer.from(await response.arrayBuffer());
}

export async function removeAssetFiles(asset) {
  const keys = [asset.key, ...(asset.variants || []).map((v) => v.key)].filter(Boolean);
  if (asset.driver === "LOCAL") {
    for (const key of keys) if (localKey.test(key)) await unlink(path.join(assetRoot(), key)).catch(() => {});
    return;
  }
  const sdk = configuredCloudinary();
  for (const key of keys)
    await sdk.uploader
      .destroy(key, { resource_type: "image", type: asset.visibility === "PUBLIC" ? "upload" : "authenticated", invalidate: true })
      .catch(() => {});
}
