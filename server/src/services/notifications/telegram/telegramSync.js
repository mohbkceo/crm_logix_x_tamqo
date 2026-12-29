import { Order, Shipment } from "../../../models/index.js";
import { User } from "../../../models/security.js";
import { Membership, Role } from "../../../core/tenancy/models.js";
import { TrackingEvent, TrackingIssue } from "../../../models/tracking.js";
import {
  TelegramScreen,
  TelegramTask,
  TelegramSetting,
  TelegramDraft,
} from "../../../models/telegram.js";
import {
  activeOrganizationId,
  runUnscoped,
  withOrganization,
} from "../../../core/tenancy/context.js";
import { dateKey, dayStart } from "../../../domain/period.js";
import { activeClient } from "./telegramSettings.js";
import { loadOrder, refreshOrderMessages } from "./telegramOrderActions.js";
import { resolveTelegramUser } from "./telegramLinking.js";
import { card, screenFor, report, fingerprint } from "./telegramScreens.js";
import { orderAccess, rights } from "./telegramScope.js";

const day = 86400000;
async function enqueue(key, type, orderId, userId, due, data = {}) {
  const job = {
    key,
    type,
    orderId,
    userId,
    due,
    data,
    done: false,
    expiresAt: new Date(+due + 30 * day),
  };
  await TelegramTask.updateOne(
    { key },
    { $setOnInsert: job },
    { upsert: true, timestamps: false },
  ).catch((e) => {
    if (e.code !== 11000) throw e;
  });
}

function waitingForDesign(o) {
  return (
    o &&
    !o.deletedAt &&
    !o.confirmationHold &&
    !o.importBatchId &&
    ["NEW", "CONFIRMED", "PREPARING"].includes(o.status) &&
    o.tracking?.stage === "PREPARING" &&
    !o.tracking.courierOwned
  );
}

// The order outbox releases this only after the upload wait. Private delivery
// has separate retries so a blocked designer chat cannot hold up the group.
export async function queueDesignOrder(order, now = new Date()) {
  if (!waitingForDesign(order) || order.tracking.designerId) return;
  await enqueue("design:" + order._id, "design", order._id, null, now, {
    entered: order.tracking.stageEnteredAt,
  });
}

async function notifyDesigners(order, now, data) {
  const roles = await Role.distinct("_id", { operationalRoles: "DESIGNER" });
  const members = await Membership.find({
    organizationId: activeOrganizationId(),
    status: "ACTIVE",
    $or: [
      { inheritUserGrants: true },
      { operationalRoles: "DESIGNER" },
      { roleId: { $in: roles } },
    ],
  })
    .select("userId inheritUserGrants")
    .lean();
  const ids = await User.distinct("_id", {
    status: "ACTIVE",
    telegramUserId: { $type: "string" },
    $or: [
      {
        _id: {
          $in: members.filter((m) => m.inheritUserGrants).map((m) => m.userId),
        },
        operationalRoles: "DESIGNER",
      },
      {
        _id: {
          $in: members.filter((m) => !m.inheritUserGrants).map((m) => m.userId),
        },
      },
    ],
  });
  for (const id of ids)
    await enqueue(
      "designer:" + order._id + ":" + id,
      "designer",
      order._id,
      id,
      now,
      data,
    );
}

// Read committed changes outside CRM transactions. Overlap windows to cover
// ordinary transaction latency. Stable task keys make overlap harmless.
export async function scanWorkspace(now = new Date()) {
  const cursor = await TelegramTask.findOne({ key: "cursor" }).lean();
  const since = new Date(+(cursor?.due || now) - 60000);
  const window = { $gte: since, $lte: now };
  const changes = Order.find({ updatedAt: window })
    .select(
      "status tracking createdBy confirmation confirmationHold images updatedAt revision statusHistory deletedAt importBatchId",
    )
    .lean();
  for await (const o of changes.cursor()) {
    const id = o._id,
      t = o.tracking,
      c = o.confirmation;
    await enqueue(
      "refresh:" + id + ":" + +o.updatedAt,
      "refresh",
      id,
      null,
      now,
    );
    if (o.deletedAt || o.importBatchId) continue;
    // Automated orders first enter the design queue after phone confirmation.
    if (c?.confirmedAt >= since && c.confirmedAt <= now)
      await queueDesignOrder(o, now);
    const notify = (key, userId, text) =>
      userId &&
      enqueue(key + ":" + id + ":" + userId, "notice", id, userId, now, {
        text,
      });
    if (c?.assignee?.userId && c.assignedAt >= since)
      await notify(
        "calls:" + +c.assignedAt,
        c.assignee.userId,
        "Assigned for confirmation",
      );
    if (c?.status === "CALLBACK" && c.callbackAt) {
      const userId = c.assignee?.userId || c.history.at(-1)?.actor?.userId;
      if (userId)
        await enqueue(
          "callback:" + id + ":" + +c.callbackAt + ":" + userId,
          "callback",
          id,
          userId,
          c.callbackAt,
        );
    }
    if (o.status === "FAILED_DELIVERY")
      await notify(
        "failed:" + +o.statusHistory.at(-1)?.at,
        o.createdBy?.userId,
        "Delivery failed",
      );
    if (t) {
      const target =
        t.stage === "PREPARING"
          ? t.designerId
          : t.stage === "AT_PRODUCTION"
            ? t.productionId
            : null;
      if (target) {
        const assignment = await TrackingEvent.findOne({
          orderId: id,
          kind: "TRACKING_ASSIGNED",
          at: window,
        })
          .sort({ at: -1 })
          .lean();
        if (t.stageEnteredAt >= since || assignment)
          await notify(
            "stage:" + +t.stageEnteredAt,
            target,
            t.stage === "PREPARING" ? "Assigned for design" : "At production",
          );
        if (t.stageEnteredAt && process.env.TELEGRAM_STAGE_ALERTS === "true")
          await enqueue(
            "delay:" + id + ":" + +t.stageEnteredAt + ":" + target,
            "delay",
            id,
            target,
            new Date(+t.stageEnteredAt + 4 * day),
            { entered: t.stageEnteredAt },
          );
        const image = o.images.at(-1);
        if (
          image?.uploadedAt >= since &&
          String(image.uploadedBy?.userId) !== String(target)
        )
          await notify("image:" + image._id, target, "New artwork");
      }
    }
  }
  for await (const shipment of Shipment.find({ updatedAt: window })
    .select("orderId updatedAt")
    .lean()
    .cursor())
    await enqueue(
      "shipment:" + shipment._id + ":" + +shipment.updatedAt,
      "refresh",
      shipment.orderId,
      null,
      now,
      { shipment: true },
    );
  for await (const issue of TrackingIssue.find({ updatedAt: window })
    .lean()
    .cursor()) {
    const o = await Order.findById(issue.orderId)
      .select("createdBy tracking confirmation")
      .lean();
    if (!o) continue;
    const resolved = issue.status === "RESOLVED";
    const team = issue.typeSnapshot.responsibleTeam;
    const sales =
      o.confirmation?.assignee?.userId ||
      o.confirmation?.confirmedBy?.userId ||
      o.createdBy?.userId;
    const target = resolved
      ? issue.reporter.userId
      : team === "DESIGNER"
        ? o.tracking?.designerId || sales
        : team?.startsWith("PRODUCTION")
          ? o.tracking?.productionId || sales
          : sales;
    if (target)
      await enqueue(
        "issue:" + issue._id + ":" + issue.status,
        "notice",
        o._id,
        target,
        now,
        {
          text: resolved ? "Issue resolved" : "Issue reported",
          issueId: issue._id,
          status: issue.status,
        },
      );
  }
  for await (const draft of TelegramDraft.find({
    updatedAt: window,
    orderId: { $ne: null },
  })
    .lean()
    .cursor())
    await enqueue(
      "created:" + draft._id,
      "notice",
      draft.orderId,
      draft.userId,
      now,
      { text: "Order created" },
    );
  if (
    process.env.TELEGRAM_DAILY_SUMMARY === "true" &&
    now - dayStart(now) >= 18 * 3600000
  ) {
    for (const id of await TelegramScreen.distinct("userId", {
      updatedAt: { $gte: dayStart(now) },
    }))
      await enqueue("daily:" + dateKey(now) + ":" + id, "daily", null, id, now);
  }
  await TelegramTask.updateOne(
    { key: "cursor" },
    {
      $max: { due: now },
      $set: { done: true, expiresAt: new Date(+now + 30 * day) },
    },
    { upsert: true },
  );
}

async function linked(id, chatId) {
  const account = await User.findById(id).select("telegramUserId").lean();
  if (!account?.telegramUserId || (chatId && account.telegramUserId !== chatId))
    return null;
  const user = await resolveTelegramUser({ id: account.telegramUserId });
  return String(user?._id) === String(id) ? user : null;
}
async function deliver(task, client, now) {
  const { orderId: id, userId, type, data = {} } = task;
  if (type === "design" || type === "designer") {
    const order = await Order.findById(id).lean();
    // Assigned work has its own targeted stage notice. Discard stale
    // broadcasts, including orders that left and returned to preparing.
    if (
      !waitingForDesign(order) ||
      order.tracking.designerId ||
      +order.tracking.stageEnteredAt !== +data.entered
    )
      return;
    if (type === "design") return notifyDesigners(order, now, data);
    const designer = await linked(userId);
    if (
      !designer?.operationalRoles?.includes("DESIGNER") ||
      !rights(designer).track ||
      !(await orderAccess(designer, id)).production
    )
      return;
    return card(
      {
        user: designer,
        client,
        screen: screenFor(designer, designer.telegramUserId),
      },
      id,
      { notice: "🎨 New order for design" },
    );
  }
  if (type === "refresh") {
    const { order, shipment } = await loadOrder(id);
    if (!order || order.deletedAt) return;
    await refreshOrderMessages(client, order, shipment, {
      retryTransient: true,
    });
    const screens = await TelegramScreen.find({
      orderId: id,
      expiresAt: { $gt: now },
      prompt: null,
    })
      .sort({ updatedAt: -1 })
      .limit(50);
    for (const s of screens) {
      if (
        !data.shipment &&
        s.revision === order.revision &&
        s.media === fingerprint(order)
      )
        continue;
      const user = await linked(s.userId, s.chatId);
      if (!user) continue;
      try {
        await card({ user, screen: s, client }, id);
      } catch (e) {
        if (e.status !== 403 && e.name !== "VersionError" && !e.destination)
          throw e;
      }
    }
    return;
  }
  const user = await linked(userId);
  if (!user) return;
  const screen = screenFor(user, user.telegramUserId);
  const ctx = { user, screen, client };
  if (type === "daily") {
    screen.state = { range: { period: "today" } };
    return report(ctx);
  }
  const access = await orderAccess(user, id);
  const order = await Order.findById(id).lean();
  const c = order.confirmation,
    t = order.tracking;
  if (
    type === "callback" &&
    (!access.automated ||
      !rights(user).auto ||
      !order.confirmationHold ||
      c?.status !== "CALLBACK" ||
      +c.callbackAt !== +task.due ||
      String(c.assignee?.userId || c.history.at(-1)?.actor?.userId) !==
        String(userId))
  )
    return;
  if (
    type === "delay" &&
    (+t?.stageEnteredAt !== +data.entered ||
      !["PREPARING", "AT_PRODUCTION"].includes(t?.stage) ||
      t.courierOwned)
  )
    return;
  if (
    type === "delay" &&
    String(t.stage === "PREPARING" ? t.designerId : t.productionId) !==
      String(userId)
  )
    return;
  if (
    task.key.startsWith("stage:") &&
    (String(t?.stage === "PREPARING" ? t.designerId : t?.productionId) !==
      String(userId) ||
      !task.key.startsWith("stage:" + +t?.stageEnteredAt + ":"))
  )
    return;
  if (
    task.key.startsWith("calls:") &&
    String(c?.assignee?.userId) !== String(userId)
  )
    return;
  if (task.key.startsWith("failed:") && order.status !== "FAILED_DELIVERY")
    return;
  if (
    data.issueId &&
    !(await TrackingIssue.exists({
      _id: data.issueId,
      orderId: id,
      status: data.status,
    }))
  )
    return;
  const notice =
    type === "callback"
      ? "📞 Callback due"
      : type === "delay"
        ? "Waiting 4 days"
        : data.text;
  await card(ctx, id, { notice });
}
export async function processWorkspaceTasks(
  client,
  now = new Date(),
  limit = 10,
) {
  for (let i = 0; i < limit; i++) {
    const job = await TelegramTask.findOneAndUpdate(
      {
        done: false,
        due: { $lte: now },
        $or: [{ lockedUntil: null }, { lockedUntil: { $lte: now } }],
      },
      { $inc: { attempts: 1 }, $set: { lockedUntil: new Date(+now + 180000) } },
      { new: true, sort: { due: 1 } },
    );
    if (!job) break;
    const filter = { _id: job._id, attempts: job.attempts };
    try {
      await deliver(job, client, now);
      await TelegramTask.updateOne(filter, { $set: { done: true } });
    } catch (error) {
      const done =
        job.attempts >= 8 ||
        error.destination ||
        [403, 404].includes(error.status);
      const wait = Math.max(error.retryAfter || 0, 2 ** job.attempts * 10);
      await TelegramTask.updateOne(filter, {
        $set: {
          done: Boolean(done),
          lockedUntil: new Date(+now + wait * 1000),
        },
      });
      if (error.retryAfter) break;
    }
  }
}
let lastScan = 0;
export async function runWorkspaceBatch() {
  if (Date.now() - lastScan < 15000) return;
  lastScan = Date.now();
  const bots = await runUnscoped(() =>
    TelegramSetting.find({ enabled: true }).select("organizationId").lean(),
  );
  for (const bot of bots)
    await withOrganization(bot.organizationId, async () => {
      const { client } = await activeClient();
      if (client) {
        await scanWorkspace();
        await processWorkspaceTasks(client);
      }
    });
}
