import { TelegramScreen, TelegramLease } from "../../../models/telegram.js";
import { Order } from "../../../models/index.js";
import { TrackingIssue, TrackingEvent } from "../../../models/tracking.js";
import { User } from "../../../models/security.js";
import { can, P } from "../../../authorization.js";
import { trackingScope } from "../../trackingService.js";
import { STAGE_ACTIONS } from "../../../../../shared/tracking.js";
import { config } from "../../../config.js";
import {
  activeOrganizationId,
  currentIsLegacy,
} from "../../../core/tenancy/context.js";
import { LEGACY_ORGANIZATION_ID } from "../../../core/tenancy/legacy.js";
import { dayStart } from "../../../domain/period.js";
import { assert } from "../../../errors.js";
import { normalizeWhatsApp, whatsAppUrl } from "../../../domain/whatsapp.js";
import { isEditableOrder } from "../../orderService.js";
import {
  rights,
  queueFilter,
  queues,
  queueSort,
  uploadCategories,
  orderAccess,
} from "./telegramScope.js";
import {
  escapeHtml as esc,
  formatMoney,
  humanStatus,
  orderUrl,
  daysSince,
} from "./telegramOrderFormatter.js";
import {
  ACTIONS,
  availableActions,
  loadOrder,
} from "./telegramOrderActions.js";
import { loadOrderPhotos, orderedImages } from "./telegramOrderMedia.js";
import { periods, personalReport } from "./telegramReports.js";

export const button = (text, action) => ({ text, action });
export const home = button("🏠 Home", "home"),
  back = button("‹ Back", "card");
export const pairs = (items) =>
  items.filter(Boolean).reduce((rows, item, i) => {
    if (i % 2 === 0) rows.push([]);
    rows.at(-1).push(item);
    return rows;
  }, []);
export const mini = (text, path) =>
  /^https:\/\//.test(config.clientUrl)
    ? {
        text,
        web_app: {
          url:
            config.clientUrl.replace(/\/$/, "") +
            "/telegram/" +
            (activeOrganizationId() || LEGACY_ORGANIZATION_ID) +
            "/" +
            path,
        },
      }
    : null;
export const screenFor = (user, chatId, state = {}) =>
  new TelegramScreen({
    userId: user._id,
    chatId,
    state,
    expiresAt: new Date(Date.now() + 86400000),
  });
export async function display(
  ctx,
  text,
  rows,
  { fresh = false, prompt, card = false } = {},
) {
  const { client, screen: s } = ctx;
  const buttons = [];
  const keyboard = rows
    .map((row) =>
      row.filter(Boolean).map((b) => {
        if (!b.action) return b;
        const index = buttons.push(b.action) - 1;
        return {
          text: b.text,
          callback_data: "w:" + s._id + ":" + (s.generation + 1) + ":" + index,
        };
      }),
    )
    .filter((row) => row.length);
  s.generation++;
  s.buttons = buttons;
  s.prompt = prompt;
  if (!card) {
    s.orderId = undefined;
    s.revision = undefined;
    s.media = undefined;
  }
  s.markModified("state");
  const args = { chatId: s.chatId, text, keyboard };
  if (s.messageId && !fresh) {
    try {
      await client.editMessageText({ ...args, messageId: s.messageId });
    } catch (e) {
      if (!/not modified/i.test(e.message)) throw e;
    }
  } else s.messageId = (await client.sendMessage(args)).message_id;
  await s.save();
}
export function workOptions(user) {
  const { track, auto } = rights(user);
  const eligible = (key) => {
    const action = STAGE_ACTIONS[key];
    return (
      track &&
      can(user, action.permission) &&
      (["SUPER_ADMIN", "ADMIN"].includes(user.role) ||
        user.operationalRoles?.some((r) => action.roles.includes(r)))
    );
  };
  return [
    eligible("PREPARING:AT_PRODUCTION") && button("🎨 Design", "begin waiting"),
    eligible("AT_PRODUCTION:READY_TO_SHIP") &&
      button("🏭 Production", "begin factory"),
    auto &&
      (can(user, P.autoOrders.confirm) || can(user, P.autoOrders.outcome)) &&
      button("📞 Confirmation", "begin calls"),
  ].filter(Boolean);
}
export async function dashboard(ctx) {
  const { user, screen: s } = ctx;
  const { sales, auto, track, create, reports, imports } = rights(user);
  const count = async (queue) =>
    Order.countDocuments(await queueFilter(user, { queue }));
  const today = dayStart();
  const roles = user.operationalRoles || [];
  const labels = [
    track && roles.includes("DESIGNER") && "Design",
    track && roles.some((r) => r.startsWith("PRODUCTION")) && "Production",
    sales && (create || (!track && !auto)) && "Sales",
    auto && "Confirmation",
  ].filter(Boolean);
  const title = labels.length === 1 ? labels[0] + " workspace" : "My workspace";
  const lines = [
    "<b>" + title + "</b>",
    "Hello, " + esc(user.name) + " 👋",
    "",
  ];
  const buttons = [];
  if (create)
    buttons.push(
      button("＋ New order", "draft"),
      button("⚡ Quick entry", "quick"),
    );
  if (sales || track || auto)
    buttons.push(button("📦 My orders", "mine"), button("🔎 Search", "search"));
  if (track) {
    const [waiting, factory, [activity]] = await Promise.all([
      count("waiting"),
      count("factory"),
      TrackingEvent.aggregate([
        {
          $match: {
            "actor.userId": user._id,
            kind: "TRACKING_STAGE_CHANGED",
            newStage: { $in: ["AT_PRODUCTION", "READY_TO_SHIP"] },
            at: { $gte: today },
          },
        },
        {
          $lookup: {
            from: Order.collection.name,
            localField: "orderId",
            foreignField: "_id",
            pipeline: [
              {
                $match: {
                  ...trackingScope(user),
                  deletedAt: { $exists: false },
                },
              },
              { $project: { _id: 1 } },
            ],
            as: "visible",
          },
        },
        { $match: { "visible.0": { $exists: true } } },
        { $count: "n" },
      ]),
    ]);
    const completed = activity?.n || 0;
    lines.push(
      "🟠 Preparing · " + waiting + "   🏭 Production · " + factory,
      "Completed today · " + completed,
    );
    buttons.push(
      button("🟠 Preparing", "list waiting"),
      button("🏭 Production", "list factory"),
      button("Ready to ship", "list ready"),
      button("Unassigned", "list free"),
    );
    if (can(user, P["tracking.issue"].view))
      buttons.push(
        button("⚠️ Issues · " + (await count("issues")), "list issues"),
      );
  }
  if (sales) {
    const filter = await queueFilter(user, {
      queue: "mine",
      filters: { period: "today" },
    });
    const [stats] = await Order.aggregate([
      { $match: filter },
      {
        $group: {
          _id: null,
          n: { $sum: 1 },
          value: { $sum: "$totalOrderValue" },
          pending: { $sum: { $cond: [{ $eq: ["$status", "NEW"] }, 1, 0] } },
          confirmed: {
            $sum: {
              $cond: [{ $in: ["CONFIRMED", "$statusHistory.status"] }, 1, 0],
            },
          },
        },
      },
    ]);
    lines.push(
      "My orders today · " +
        (stats?.n || 0) +
        " · " +
        formatMoney(stats?.value),
      "Confirmed · " +
        (stats?.confirmed || 0) +
        "   Pending · " +
        (stats?.pending || 0),
    );
    buttons.push(button("Failed deliveries", "list failed"));
  }
  if (auto)
    buttons.push(button("📞 Calls · " + (await count("calls")), "list calls"));
  if (reports || track || auto) buttons.push(button("📊 Activity", "periods"));
  if (imports) buttons.push(mini("Import Excel", "import"));
  if (workOptions(user).length) buttons.push(button("▶ Work mode", "work"));
  buttons.push(button("↻ Refresh", "home"));
  s.state = {};
  return display(ctx, lines.join("\n"), pairs(buttons));
}
export async function list(ctx) {
  const { screen: s, user } = ctx,
    state = s.state;
  const filter = await queueFilter(user, state);
  const n = await Order.countDocuments(filter),
    pages = Math.max(1, Math.ceil(n / 6));
  const page = (state.page = Math.max(1, Math.min(pages, state.page || 1)));
  const orders = await Order.find(filter)
    .sort(queueSort(state.queue))
    .skip((page - 1) * 6)
    .limit(6)
    .select("orderNumber tracking.stage status customer.name items.name")
    .lean();
  const rows = orders.map((o, i) => [
    button(
      (
        o.orderNumber.replace(/^ORD-\d{4}-0*/, "#") +
        " · " +
        (o.items[0]?.name || "").slice(0, 19) +
        " · " +
        (o.customer?.name || "").slice(0, 12)
      ).slice(0, 56),
      "open " + o._id + " " + i,
    ),
  ]);
  if (pages > 1)
    rows.push([
      page > 1 && button("‹ Previous", "page -1"),
      button(page + "/" + pages, "list"),
      page < pages && button("Next ›", "page 1"),
    ]);
  rows.push([button("Filter", "filter"), button("Search", "search"), home]);
  const detail = [state.search, ...Object.values(state.filters || {})]
    .filter(Boolean)
    .map(esc)
    .join(" · ");
  return display(
    ctx,
    "<b>" +
      queues[state.queue] +
      " · " +
      n +
      "</b>\n" +
      detail +
      (n ? "\nChoose an order to see its artwork." : "\nNo matching orders."),
    rows,
  );
}
export async function report(ctx) {
  const { user, screen: s } = ctx,
    data = await personalReport(user, s.state.range);
  const rows = [
    [
      rights(user).sales &&
        rights(user).reports &&
        button("View orders", "orders"),
      button("Change period", "periods"),
    ],
    [mini("Details", "report?" + new URLSearchParams(s.state.range)), home],
  ];
  if (can(user, P.analytics.export))
    rows.unshift([
      button("Export PDF", "export pdf"),
      button("Excel", "export xlsx"),
    ]);
  return display(
    ctx,
    "<b>" +
      esc(data.title) +
      "</b>\n" +
      data.rows
        .map(([label, value]) => esc(label.slice(0, 60)) + " · " + esc(value))
        .join("\n"),
    rows,
  );
}
export const choosePeriod = (ctx, mode) =>
  display(ctx, "<b>Choose a period</b>", [
    ...pairs(
      Object.entries(periods).map(([key, label]) =>
        button(label, mode + " " + key),
      ),
    ),
    [home],
  ]);

export async function sendArtwork(client, chatId, order) {
  const { photos, failed } = await loadOrderPhotos(order);
  if (photos.length === 1) await client.sendPhoto({ chatId, photo: photos[0] });
  if (photos.length > 1) await client.sendMediaGroup({ chatId, photos });
  return failed;
}
export const fingerprint = (o) =>
  orderedImages(o)
    .map((i) => String(i._id) + ":" + (i.sha256 || i.version || i.uploadedAt))
    .join(",");
export async function card(ctx, id, { fresh = false, notice = "" } = {}) {
  const { user, screen: s, client } = ctx;
  const { order: o, shipment, contact } = await loadOrder(id);
  const access = await orderAccess(user, id);
  assert(o && !o.deletedAt, "Order unavailable.", 404);
  const { production, commercial, automated } = access,
    sales = commercial || automated;
  const t = o.tracking,
    c = o.confirmation,
    images = orderedImages(o);
  const categories = uploadCategories(user, o, access);
  const codes = (await availableActions(user, o, shipment)).filter((code) =>
    code.startsWith("G") ? production : sales,
  );
  const rows = [],
    state = s.state;
  if (
    o.items.length > 6 ||
    o.items.some((i) => i.specifications?.length > 180) ||
    o.note?.length > 300
  )
    rows.push([button("Full instructions", "details 0")]);
  if (state.work)
    rows.push([button("⏸ Pause", "pause"), button("Skip ›", "next")]);
  const who =
    t?.designerId && production
      ? await User.findById(t.designerId).select("name").lean()
      : null;
  const lines = [
    notice && esc(notice),
    state.work && sessionLine(state),
    "<b>📦 " + esc(o.orderNumber) + "</b>",
    (t?.important ? "🔴 Urgent · " : "") + "Order · " + humanStatus(o.status),
    t &&
      "<b>Stage · " +
        humanStatus(t.stage) +
        "</b> · " +
        (daysSince(t.stageEnteredAt) || 0) +
        "d",
    t?.blockingIssues && "⛔ Blocking issues · " + t.blockingIssues,
    ...o.items
      .slice(0, 6)
      .map(
        (i) =>
          "\n<b>" +
          esc(i.name.slice(0, 80)) +
          " × " +
          i.quantity +
          "</b>" +
          (i.specifications ? "\n" + esc(i.specifications.slice(0, 180)) : ""),
      ),
    o.items.length > 6 && "+" + (o.items.length - 6) + " more",
    o.note && "📝 " + esc(o.note.slice(0, 300)),
    "👤 " + esc(o.customer.name) + " · " + esc(o.location?.wilayaName),
    production &&
      "Sales · " +
        esc(o.createdBy?.name || "—") +
        "   Design · " +
        esc(who?.name || "Unassigned"),
    sales &&
      "📞 " + esc(o.customer.phoneA) + " · " + formatMoney(o.totalOrderValue),
    automated &&
      c &&
      humanStatus(c.status) +
        " · " +
        c.attempts +
        " attempts" +
        (c.status === "CALLBACK" && c.callbackAt
          ? " · " +
            new Date(c.callbackAt).toLocaleString("en-GB", {
              timeZone: "Africa/Algiers",
            })
          : ""),
    shipment?.tracking &&
      "Tracking · <code>" + esc(shipment.tracking) + "</code>",
    images.length
      ? "📎 " +
        images.length +
        " · " +
        [...new Set(images.map((i) => i.category || "Reference"))].join(", ")
      : "No attachment available" +
        (o.items.some((i) => i.business === "LOGIX" || i.requiresProduction)
          ? "\n⚠️ Missing artwork"
          : ""),
  ];
  if (production && t?.openIssues && can(user, P["tracking.issue"].view)) {
    const issue = await TrackingIssue.findOne({ orderId: id, status: "OPEN" })
      .sort({ createdAt: -1 })
      .lean();
    if (issue)
      lines.push(
        "⚠️ " +
          esc(issue.typeSnapshot.label) +
          " · " +
          esc(issue.description.slice(0, 160)) +
          " · " +
          esc(issue.reporter.name),
      );
  }
  const action = (code) =>
    button(
      code === "AB" ? "🕐 Call later" : ACTIONS[code].label,
      "act " + code,
    );
  for (const code of codes.filter((k) => k.startsWith("G")))
    rows.push([action(code)]);
  rows.push(...pairs(codes.filter((k) => !k.startsWith("G")).map(action)));
  if (sales && o.customer.phoneA) {
    const call = [
      { text: "📞 Copy phone", copy_text: { text: o.customer.phoneA } },
    ];
    try {
      const url = whatsAppUrl(normalizeWhatsApp(o.customer.phoneA));
      if (url) call.push({ text: "WhatsApp", url });
    } catch {
      /* no valid WhatsApp number */
    }
    rows.push(call);
  }
  rows.push([
    categories.length &&
      images.length < 6 &&
      button(
        images.length ? "Upload design / image" : "Upload Image",
        "upload",
      ),
    images.length && button("📂 Files", "files"),
  ]);
  if (production && can(user, P.tracking.assign))
    rows.push([
      button("Assign designer", "team designerId"),
      button("Assign production", "team productionId"),
    ]);
  const original =
    images.findLast((i) => i.category === "Production") || images[0];
  if (production && original)
    rows.push([
      button(
        "Download original · " + (original.category || "Reference"),
        "file " + original._id,
      ),
    ]);
  rows.push([
    production &&
      can(user, P["tracking.issue"].create) &&
      button("Report issue", "types"),
    production &&
      t?.openIssues &&
      can(user, P["tracking.issue"].view) &&
      button("Issues · " + t.openIssues, "issues"),
    production &&
      can(user, P["tracking.contacts"].view) &&
      contact && { text: "💬 Sales", url: contact.url },
  ]);
  rows.push([
    sales &&
      (can(user, P.orders.viewAll) ||
        (can(user, P.orders.viewOwn) &&
          String(o.createdBy?.userId) === String(user._id))) &&
      currentIsLegacy() &&
      isEditableOrder(o) &&
      categories.includes("Reference") &&
      mini("Edit order", "edit/" + id),
    commercial && orderUrl(o) && { text: "Open CRM", url: orderUrl(o) },
  ]);
  rows.push([
    !state.work && state.queue && button("‹ Back", "list"),
    home,
    button("↻", "card"),
    !state.work && state.queue && button("Next ›", "next"),
  ]);
  const media = fingerprint(o);
  fresh = fresh || String(s.orderId) !== String(id) || media !== s.media;
  if (fresh && images.length) {
    const failed = await sendArtwork(client, s.chatId, o).catch((error) => {
      if (error.code === "TELEGRAM_REJECTED") return images.length;
      throw error;
    });
    if (failed) lines.push("Some previews unavailable. Try Files.");
    s.media = failed ? "retry" : media;
  } else s.media = media;
  s.orderId = id;
  s.revision = o.revision;
  return display(ctx, lines.filter(Boolean).join("\n"), rows, {
    fresh,
    card: true,
  });
}
function sessionLine(state) {
  return (
    "▶ " +
    queues[state.queue] +
    " · " +
    state.done +
    "/" +
    state.total +
    " done · " +
    state.remaining +
    " left" +
    (state.queue === "calls"
      ? "\nConfirmed " +
        (state.AY || 0) +
        " · No answer " +
        (state.AN || 0) +
        " · Cancelled " +
        (state.AZ || 0)
      : "")
  );
}
export async function nextOrder(ctx, completed) {
  const { screen: s, user } = ctx,
    state = s.state;
  if (!state.work) {
    const filter = await queueFilter(user, state);
    const offset = (state.page - 1) * 6 + state.index;
    const current = await Order.exists({ $and: [filter, { _id: s.orderId }] });
    const o = await Order.findOne(filter)
      .sort(queueSort(state.queue))
      .skip(offset + Number(Boolean(current)))
      .select("_id");
    if (!o) return list(ctx);
    state.index = (state.index + Number(Boolean(current))) % 6;
    if (!state.index && current) state.page++;
    return card(ctx, o._id, { fresh: true });
  }
  if (s.orderId) {
    await TelegramLease.deleteOne({ screenId: s._id, orderId: s.orderId });
    if (completed) {
      state.done++;
      state[completed] = (state[completed] || 0) + 1;
    }
    state.seen.push(String(s.orderId));
  }
  assert(
    workOptions(user).some((o) => o.action === "begin " + state.queue),
    "Session access changed.",
    403,
  );
  const filter = await queueFilter(user, state);
  filter.$and.push({ _id: { $nin: state.seen } });
  if (state.queue !== "calls")
    filter.$and.push({
      "tracking.blockingIssues": { $not: { $gt: 0 } },
      "tracking.courierOwned": { $ne: true },
      [state.queue === "waiting"
        ? "tracking.designerId"
        : "tracking.productionId"]: { $in: [null, user._id] },
    });
  state.remaining = await Order.countDocuments(filter);
  state.total ??= state.remaining;
  for await (const o of Order.find(filter)
    .sort(queueSort(state.queue))
    .select("_id")
    .cursor()) {
    try {
      const lease = await TelegramLease.findOneAndUpdate(
        {
          orderId: o._id,
          $or: [{ expiresAt: { $lte: new Date() } }, { screenId: s._id }],
        },
        {
          $set: {
            userId: user._id,
            screenId: s._id,
            expiresAt: new Date(Date.now() + 900000),
          },
        },
        { upsert: true, new: true },
      );
      if (lease) return card(ctx, o._id, { fresh: true });
    } catch (e) {
      if (e.code !== 11000) throw e;
    }
  }
  return display(ctx, sessionLine(state) + "\nNo more available orders.", [
    [button("New session", "work"), home],
  ]);
}
