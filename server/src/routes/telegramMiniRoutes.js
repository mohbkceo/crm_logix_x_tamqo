import { moduleEnabled } from "../../../shared/modules.js";
import { Router } from "express";
import { createHmac, timingSafeEqual } from "node:crypto";
import multer from "multer";
import { z } from "zod";
import { assert, AppError } from "../errors.js";
import { withOrganization, currentIsLegacy } from "../core/tenancy/context.js";
import { can, P } from "../authorization.js";
import { User } from "../models/security.js";
import { Order } from "../models/index.js";
import { TelegramDraft } from "../models/telegram.js";
import { MediaCleanup } from "../models/media.js";
import {
  cloudinaryStorage,
  MAX_IMAGE_BYTES,
  prepareImage,
} from "../services/cloudinaryStorage.js";
import { objectId } from "../services/filters.js";
import {
  loadSetting,
  decryptToken,
  clientFor,
} from "../services/notifications/telegram/telegramSettings.js";
import { personalReport } from "../services/notifications/telegram/telegramReports.js";
import { readOriginal } from "../services/notifications/telegram/telegramOrderMedia.js";
import { orderAccess } from "../services/notifications/telegram/telegramScope.js";

export function verifyInitData(raw, token, now = Date.now()) {
  const params = new URLSearchParams(raw);
  const hash = params.get("hash");
  if (
    !token ||
    !/^([a-f0-9]{64})$/.test(hash) ||
    new Set(params.keys()).size !== params.size
  )
    return null;
  params.delete("hash");
  params.sort();
  const check = [...params].map(([k, v]) => k + "=" + v).join("\n");
  const key = createHmac("sha256", "WebAppData").update(token).digest();
  const expected = createHmac("sha256", key).update(check).digest();
  const age = now - Number(params.get("auth_date")) * 1000;
  if (
    !timingSafeEqual(expected, Buffer.from(hash, "hex")) ||
    !Number.isFinite(age) ||
    age < -30000 ||
    age > 3600000
  )
    return null;
  try {
    const from = JSON.parse(params.get("user"));
    return Number.isSafeInteger(from?.id) && from.id > 0 && !from.is_bot
      ? from
      : null;
  } catch {
    return null;
  }
}
// The Mini App credential never creates a browser session and is not accepted
// by settings, team administration, payment, cancellation or platform APIs.
const paths = {
  GET: /^\/(?:telegram-mini\/(?:me|report|draft\/[a-f0-9]{24}(?:\/[0-5])?)|config|customers|delivery-agencies(?:\/[a-f0-9]{24}\/(?:rates|communes|pickup-hubs))?|imports\/orders\/history|orders\/[a-f0-9]{24}|order-media\/[a-f0-9]{24}(?:\/[a-f0-9]{24})?)$/,
  POST: /^\/(?:telegram-mini\/draft\/[a-f0-9]{24}|orders|order-media\/[a-f0-9]{24}|imports\/orders\/(?:preview|commit))$/,
  PATCH: /^\/orders\/[a-f0-9]{24}$/,
};
export async function miniAuth(req, res, next) {
  assert(paths[req.method]?.test(req.path), "Unavailable in Telegram.", 403);
  const org = objectId(req.get("X-Organization-Id"));
  const setting = await withOrganization(org, () =>
    loadSetting({ withSecrets: true }),
  );
  const from =
    setting.enabled &&
    verifyInitData(req.get("X-Telegram-Init"), decryptToken(setting));
  assert(from, "Reopen the form from Telegram.", 401);
  const account = await User.findOne({
    telegramUserId: String(from.id),
    status: "ACTIVE",
  });
  assert(account, "Link your active CRM account.", 403);
  req.user = account;
  req.actor = { userId: account._id, name: account.name };
  req.telegram = { chatId: String(from.id), setting };
  res.set("Cache-Control", "private, no-store");
  next();
}

export const miniRoutes = Router();
miniRoutes.use((req, _res, next) => {
  assert(
    req.telegram && !req.user.supportAccess,
    "Open this form in Telegram.",
    403,
  );
  req.user.telegramAuto = moduleEnabled(req.organization, "confirmation");
  req.user.telegramTracking =
    moduleEnabled(req.organization, "design") ||
    moduleEnabled(req.organization, "production");
  next();
});
miniRoutes.get("/me", (req, res) => {
  const { _id, name, role, businessAccess, permissions, operationalRoles } =
    req.user;
  res.json({ _id, name, role, businessAccess, permissions, operationalRoles });
});
miniRoutes.get("/report", async (req, res) =>
  res.json(await personalReport(req.user, req.query)),
);

function draftScope(req, id) {
  assert(
    currentIsLegacy() && can(req.user, P.orders.create),
    "Order creation denied.",
    403,
  );
  return {
    _id: objectId(id),
    userId: req.user._id,
    chatId: req.telegram.chatId,
    expiresAt: { $gt: new Date() },
  };
}
export async function getDraft(req, id) {
  const d = await TelegramDraft.findOne(draftScope(req, id));
  assert(d, "Draft expired. Open a new order in Telegram.", 404);
  return d;
}
const present = (d) => ({
  id: d._id,
  revision: d.__v,
  form: d.form,
  suggestion: d.suggestion,
  count: d.files.length,
  orderId: d.orderId,
});
miniRoutes.get("/draft/:id", async (req, res) =>
  res.json(present(await getDraft(req, req.params.id))),
);
miniRoutes.get("/draft/:id/:index", async (req, res) => {
  const d = await getDraft(req, req.params.id);
  const image = d.files[Number(req.params.index)];
  assert(image && !d.orderId, "Image unavailable.", 404);
  const buffer = image.asset
    ? await readOriginal(image.asset, true)
    : await clientFor(req.telegram.setting).download(
        image.fileId,
        MAX_IMAGE_BYTES,
      );
  if (!image.asset) await prepareImage({ buffer, mimetype: image.mime });
  res.type(image.mime).send(buffer);
});
const receive = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES, files: 6, fields: 2, fieldSize: 150000 },
}).array("image", 6);
miniRoutes.post(
  "/draft/:id",
  async (req, res, next) => {
    const d = await getDraft(req, req.params.id);
    assert(!d.orderId, "Order already saved.", 409);
    req.draft = d;
    next();
  },
  (req, res, next) =>
    receive(req, res, (error) =>
      next(
        error ? new AppError("Choose up to six images of 5 MB each.") : null,
      ),
    ),
  async (req, res) => {
    const d = req.draft;
    assert(
      Number(req.body.revision) === d.__v,
      "Draft changed. Reopen it before saving.",
      409,
    );
    let input;
    try {
      input = JSON.parse(req.body.form);
    } catch {
      throw new AppError("Invalid draft.");
    }
    const form = z
      .object({
        customer: z
          .object({ name: z.string(), phoneA: z.string() })
          .passthrough(),
        delivery: z.object({}).passthrough(),
        payment: z.object({}).passthrough(),
        location: z.object({}).passthrough(),
        items: z.array(z.object({}).passthrough()).max(50),
      })
      .passthrough()
      .parse(input);
    const files = [];
    for (const file of req.files) {
      const asset = await cloudinaryStorage.put(file, "orders");
      files.push({ mime: asset.mime, size: asset.size, asset });
    }
    d.files = files;
    d.form = form;
    await d.save();
    res.json(present(d));
  },
);

// Called inside the existing createOrder transaction. The versioned draft
// can be consumed only once, even across concurrent requests or workers.
export async function adoptDraft(req, draft, order, session) {
  const d = await TelegramDraft.findOneAndUpdate(
    { ...draftScope(req, String(draft._id)), __v: draft.__v, orderId: null },
    { $set: { orderId: order._id }, $inc: { __v: 1 } },
    { session, new: true },
  );
  assert(d, "Order already saved or draft changed. Reopen it.", 409);
  for (const f of d.files) {
    assert(f.asset, "Review all images before saving.", 409);
    order.images.push({
      ...f.asset,
      uploadedBy: req.actor,
      uploadedAt: new Date(),
      category: "Reference",
    });
    await MediaCleanup.deleteOne({ public_id: f.asset.public_id }).session(
      session,
    );
  }
  if (d.files.length) await order.save({ session });
}
export async function existingOrder(req, draft) {
  await orderAccess(req.user, draft.orderId);
  return Order.findById(draft.orderId)
    .select("orderNumber revision status")
    .lean();
}
