import { Order } from "../../../models/index.js";
import { TrackingIssue } from "../../../models/tracking.js";
import { MediaCleanup } from "../../../models/media.js";
import { audit } from "../../../models/security.js";
import { assert } from "../../../errors.js";
import { can, P } from "../../../authorization.js";
import { transaction } from "../../orderService.js";
import { canManageIssueMedia } from "../../mediaAccess.js";
import {
  cloudinaryStorage,
  IMAGE_TYPES,
  MAX_IMAGE_BYTES,
} from "../../cloudinaryStorage.js";
import { orderImagesChanged } from "../notificationOutboxService.js";
import { actor } from "./telegramOrderActions.js";
import { orderAccess, uploadCategories } from "./telegramScope.js";
import { readOriginal } from "./telegramOrderMedia.js";

export function photoFile(message) {
  const doc = message.document;
  const photo = message.photo?.at(-1);
  const file = doc || photo;
  assert(
    file?.file_id &&
      file.file_size <= MAX_IMAGE_BYTES &&
      (!doc || IMAGE_TYPES.includes(doc.mime_type)),
    "Reply with one JPEG, PNG or WebP up to 5 MB.",
  );
  return {
    fileId: file.file_id,
    mime: doc?.mime_type || "image/jpeg",
    size: file.file_size,
  };
}
export async function uploadFromChat({ user, screen: s, client }, message) {
  const file = photoFile(message);
  const { category, issueId } = s.state;
  async function check(session) {
    const access = await orderAccess(user, s.orderId, session);
    const order = await Order.findById(s.orderId).session(session);
    assert(
      order && order.revision === s.revision,
      "Order changed. Open it again before uploading.",
      409,
    );
    const issue =
      issueId &&
      (await TrackingIssue.findOne({
        _id: issueId,
        orderId: s.orderId,
        status: "OPEN",
      }).session(session));
    assert(
      issueId
        ? issue && access.production && canManageIssueMedia(user, issue)
        : uploadCategories(user, order, access).includes(category),
      "Attachment permission denied.",
      403,
    );
    const images = issue ? issue.attachments : order.images;
    assert(images.length < 6, "All six attachment slots are in use.");
    return { order, issue, images };
  }
  await check(null);
  const buffer = await client.download(file.fileId, MAX_IMAGE_BYTES);
  const asset = await cloudinaryStorage.put(
    { buffer, mimetype: file.mime },
    issueId ? "issues" : "orders",
  );
  await transaction(async (session) => {
    const { order, issue, images } = await check(session);
    images.push({
      ...asset,
      category: issue ? "Issue" : category,
      uploadedAt: new Date(),
      uploadedBy: actor(user),
    });
    await MediaCleanup.deleteOne({ public_id: asset.public_id }).session(
      session,
    );
    order.revision++;
    if (issue) await issue.save({ session });
    await order.save({ session });
    await audit(
      actor(user),
      issue ? "ISSUE_ATTACHMENT_ADDED" : "ORDER_IMAGE_ADDED",
      issue ? "TrackingIssue" : "Order",
      issue ? issue._id : order._id,
      order.businessType,
      { via: "TELEGRAM", category },
      session,
    );
  });
  if (!issueId) await orderImagesChanged(s.orderId);
}
export async function downloadOriginal(
  { user, screen: s, client },
  imageId,
  issueId,
) {
  const access = await orderAccess(user, s.orderId);
  const order = await Order.findById(s.orderId);
  assert(
    order && order.revision === s.revision,
    "Refresh before downloading.",
    409,
  );
  let image = order.images.id(imageId);
  if (issueId) {
    assert(
      access.production && can(user, P["tracking.issue"].view),
      "Issue access denied.",
      403,
    );
    image = (
      await TrackingIssue.findOne({ _id: issueId, orderId: s.orderId })
    )?.attachments.id(imageId);
  }
  assert(image, "Attachment unavailable.", 404);
  const buffer = await readOriginal(image, true);
  await client.sendDocument({
    chatId: s.chatId,
    file: {
      buffer,
      mime: image.mime || "image/webp",
      filename:
        order.orderNumber +
        "-" +
        (image.category || "Reference") +
        "-" +
        String(imageId).slice(-6) +
        "." +
        (image.format || "webp"),
    },
  });
}
