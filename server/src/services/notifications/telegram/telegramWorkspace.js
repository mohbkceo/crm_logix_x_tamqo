import { randomUUID } from "node:crypto";
import {
  TelegramScreen,
  TelegramLease,
  TelegramDraft,
} from "../../../models/telegram.js";
import { IssueType, TrackingIssue } from "../../../models/tracking.js";
import { P, can } from "../../../authorization.js";
import { assert, AppError } from "../../../errors.js";
import { dayStart, reportingRange } from "../../../domain/period.js";
import { STATUSES } from "../../../constants.js";
import { SEVERITIES } from "../../../../../shared/tracking.js";
import { recordContactOutcome } from "../../autoOrderService.js";
import {
  assignTracking,
  employeeOptions,
  createIssue,
  resolveIssue,
} from "../../trackingService.js";
import { canManageIssueMedia } from "../../mediaAccess.js";
import {
  ACTIONS,
  AUTO_PROMPTS,
  availableActions,
  executeAction,
  loadOrder,
} from "./telegramOrderActions.js";
import { escapeHtml as esc, humanStatus } from "./telegramOrderFormatter.js";
import { resolveTelegramUser } from "./telegramLinking.js";
import { rights, orderAccess, uploadCategories } from "./telegramScope.js";
import { orderedImages } from "./telegramOrderMedia.js";
import { personalReport, exportReport } from "./telegramReports.js";
import {
  photoFile,
  uploadFromChat,
  downloadOriginal,
} from "./telegramUploads.js";
import {
  workOptions,
  screenFor,
  display,
  button as b,
  pairs,
  home,
  back,
  mini,
  dashboard,
  list,
  card,
  report,
  choosePeriod,
  nextOrder,
  sendArtwork,
} from "./telegramScreens.js";

const privateOwner = (message, from) =>
  message?.chat?.type === "private" &&
  String(message.chat.id) === String(from?.id);
const active = (user, chatId) => ({
  userId: user._id,
  chatId: String(chatId),
  expiresAt: { $gt: new Date() },
});
const expired = "This screen expired or changed. Open /start for a fresh view.";
const humanError = (e) =>
  e instanceof AppError && e.status < 500
    ? e.message
    : e.name === "VersionError"
      ? expired
      : "Could not complete that request. Refresh or open /start.";
export async function startWorkspace(user, client, chatId, orderId) {
  const ctx = { user, client, screen: screenFor(user, chatId) };
  return orderId ? card(ctx, orderId) : dashboard(ctx);
}
export async function workspaceCallback(query, user, client) {
  const answer = (text, alert = false) =>
    client.answerCallbackQuery({ id: query.id, text, alert }).catch(() => {});
  if (!privateOwner(query.message, query.from))
    return answer("Open your private bot chat.", true);
  const match = /^w:([a-f0-9]{24}):(\d+):(\d+)$/.exec(query.data);
  if (!match) return answer(expired, true);
  const [, id, generation, index] = match;
  const filter = {
    ...active(user, query.from.id),
    _id: id,
    messageId: query.message.message_id,
    generation: Number(generation),
  };
  const s = await TelegramScreen.findOne(filter);
  const action = s?.buttons[Number(index)];
  if (!action) return answer(expired, true);
  const ctx = { user, client, screen: s };
  // Claim this generation before any side effect. A repeated tap cannot execute twice.
  const claim = await TelegramScreen.updateOne(
    { ...filter, __v: s.__v },
    { $inc: { generation: 1, __v: 1 } },
  );
  if (!claim.modifiedCount) return answer(expired, true);
  s.__v++;
  s.generation++;
  const claimedVersion = s.__v;
  await answer();
  try {
    await dispatch(ctx, action);
  } catch (error) {
    if (s.orderId && error.status === 409) {
      try {
        return await card(ctx, s.orderId, { notice: humanError(error) });
      } catch {
        /* permission changed */
      }
    }
    await client.sendMessage({
      chatId: s.chatId,
      text: esc(humanError(error)) + "\n/start",
    });
  } finally {
    // Non-navigation actions (downloads) and rejected requests keep their keyboard.
    await TelegramScreen.updateOne(
      { ...filter, generation: Number(generation) + 1, __v: claimedVersion },
      { $set: { generation: Number(generation) } },
    );
  }
}
function prompt(ctx, kind, text) {
  return display(ctx, text, [[ctx.screen.orderId ? back : home]], {
    prompt: kind,
    card: Boolean(ctx.screen.orderId),
  });
}
async function draft(ctx, suggestion = "", file = null) {
  const { user, screen: s } = ctx;
  assert(rights(user).create, "Order creation denied.", 403);
  let d = await TelegramDraft.findOne({
    ...active(user, s.chatId),
    orderId: null,
    ...(s.state.draftId ? { _id: s.state.draftId } : {}),
  }).sort({ createdAt: -1 });
  if (s.state.draftId && !d) throw new AppError(expired);
  if (!d)
    d = new TelegramDraft({
      userId: user._id,
      chatId: s.chatId,
      expiresAt: new Date(Date.now() + 86400000),
    });
  if (suggestion) {
    assert(
      !d.form && !d.suggestion && !d.files.length,
      "Finish or discard your saved draft before starting another.",
    );
    d.suggestion = suggestion;
  }
  if (file) {
    assert(d.files.length < 6, "This draft has six images.");
    if (!d.files.some((f) => f.fileId === file.fileId)) d.files.push(file);
  }
  await d.save();
  s.state = { draftId: String(d._id) };
  return display(
    ctx,
    "<b>Order draft · " +
      String(d._id).slice(-6) +
      "</b>\n" +
      d.files.length +
      " saved images. Forward images here or add them in the form. Review before creating." +
      (d.suggestion ? "\n\n" + esc(d.suggestion) : ""),
    [[mini("Review order", "new/" + d._id)], [b("Discard…", "discard"), home]],
    { prompt: "draft" },
  );
}
async function dispatch(ctx, action) {
  const { screen: s, user, client } = ctx;
  const [key, arg, extra] = action.split(" ");
  const state = s.state,
    r = rights(user);
  if (key === "home" || key === "pause") {
    await TelegramLease.deleteMany({ screenId: s._id });
    if (key === "pause")
      return display(ctx, "Session paused · " + state.done + " processed", [
        [b("Resume", "resume"), home],
      ]);
    return dashboard(ctx);
  }
  if (key === "draft") return draft(ctx);
  if (key === "quick")
    return prompt(
      ctx,
      "quick",
      "Forward the customer message. Check all suggestions in the order form.",
    );
  if (key === "discard")
    return display(ctx, "Discard this order draft and its images?", [
      [b("Discard draft", "discardYes"), b("Keep", "draft")],
    ]);
  if (key === "discardYes") {
    await TelegramDraft.deleteOne({
      ...active(user, s.chatId),
      _id: state.draftId,
      orderId: null,
    });
    return dashboard(ctx);
  }
  if (key === "mine")
    return display(ctx, "<b>My orders</b>", [
      [r.sales && b("Created by me", "list mine")],
      [(r.track || r.auto) && b("Assigned to me", "list assigned")],
      [(r.auto || r.sales) && b("Confirmed by me", "list confirmed")],
      [home],
    ]);
  if (key === "work")
    return display(ctx, "<b>Work mode</b>\nSelect a queue.", [
      ...workOptions(user).map((option) => [option]),
      [home],
    ]);
  if (key === "begin") {
    s.state = { queue: arg, work: true, done: 0, seen: [] };
    return nextOrder(ctx);
  }
  if (key === "resume" || key === "next") return nextOrder(ctx);
  if (key === "periods") return choosePeriod(ctx, "period");
  if (key === "filter")
    return display(ctx, "<b>Filter orders</b>", [
      [b("Created date", "dates"), b("Status", "statuses")],
      [b("Clear filters", "list " + state.queue), b("Back", "list")],
    ]);
  if (key === "dates") return choosePeriod(ctx, "date");
  if (key === "statuses")
    return display(ctx, "Order status", [
      ...pairs(STATUSES.map((k) => b(humanStatus(k), "status " + k))),
      [home],
    ]);
  if (key === "date" || key === "period") {
    if (arg === "custom")
      return prompt(
        ctx,
        key,
        "Send start and end dates as YYYY-MM-DD YYYY-MM-DD.",
      );
    if (key === "period") {
      state.range = { period: arg };
      return report(ctx);
    }
    state.filters = { ...state.filters, period: arg };
    state.page = 1;
    return list(ctx);
  }
  if (key === "orders") {
    s.state = { queue: "report", filters: state.range };
    return list(ctx);
  }
  if (key === "export") {
    const file = await exportReport(
      user,
      await personalReport(user, state.range),
      arg,
    );
    return client.sendDocument({ chatId: s.chatId, file });
  }
  if (key === "search")
    return prompt(
      ctx,
      "search",
      "Send a customer, phone, order number, tracking number, product or wilaya.",
    );
  if (key === "status") {
    state.filters = { ...state.filters, status: arg };
    state.page = 1;
    return list(ctx);
  }
  if (key === "page") {
    state.page += Number(arg);
    return list(ctx);
  }
  if (key === "list") {
    if (arg) s.state = { queue: arg };
    return list(ctx);
  }
  if (key === "open") {
    state.index = Number(extra);
    return card(ctx, arg);
  }
  const id = String(s.orderId);
  if (key === "card") return card(ctx, id);
  const access = await orderAccess(user, id);
  const { order, shipment } = await loadOrder(id);
  assert(
    order && order.revision === s.revision,
    "Order changed. Review the latest details.",
    409,
  );
  const revision = s.revision;
  const menu = (text, rows, fresh = false) =>
    display(
      ctx,
      "<b>" + esc(order.orderNumber) + "</b>\n" + text,
      [...rows, [back, home]],
      { card: true, fresh },
    );
  if (key === "details") {
    const page = Number(arg);
    const items = order.items.slice(page * 2, page * 2 + 2);
    const chunks = items.map((i) =>
      esc(
        i.name.slice(0, 100) +
          " × " +
          i.quantity +
          "\n" +
          (i.specifications || ""),
      ),
    );
    const next = (page + 1) * 2 < order.items.length;
    if (!items.length) chunks.push(esc(order.note));
    return menu(chunks.join("\n\n"), [
      [
        page > 0 && b("‹ Previous", "details " + (page - 1)),
        next && b("Next ›", "details " + (page + 1)),
        !next &&
          items.length &&
          order.note &&
          b("Note", "details " + (page + 1)),
      ],
    ]);
  }
  if (key === "file") return downloadOriginal(ctx, arg, extra);
  if (key === "files")
    return menu(
      "Download original",
      orderedImages(order).map((i, n) => [
        b(
          n +
            1 +
            " · " +
            (i.category || "Reference") +
            " · " +
            (i.format || "webp") +
            " · " +
            (i.uploadedBy?.name || "CRM").slice(0, 25),
          "file " + i._id,
        ),
      ]),
    );
  if (key === "upload")
    return menu(
      "Choose a category",
      pairs(
        uploadCategories(user, order, access).map((k) => b(k, "category " + k)),
      ),
    );
  if (key === "category" || key === "attach") {
    state.category = key === "attach" ? "Issue" : arg;
    state.issueId = key === "attach" ? arg : null;
    return prompt(
      ctx,
      "upload",
      "Reply to this message with one image for <b>" +
        esc(order.orderNumber) +
        " · " +
        state.category +
        "</b>. Send as a file to preserve quality.",
    );
  }
  if (key === "team" || key === "assign") {
    assert(
      access.production && can(user, P.tracking.assign),
      "Assignment denied.",
      403,
    );
    if (key === "team") {
      const team = await employeeOptions(user, { limit: 100 });
      const roles =
        arg === "designerId"
          ? ["DESIGNER"]
          : ["PRODUCTION", "PRODUCTION_MANAGER"];
      return menu("Select employee", [
        ...pairs(
          team
            .filter((u) => u.operationalRoles?.some((r) => roles.includes(r)))
            .slice(0, 60)
            .map((u) => b(u.name, "assign " + arg + " " + u._id)),
        ),
        [b("Remove assignment", "assign " + arg + " remove")],
      ]);
    }
    const t = order.tracking;
    await assignTracking(user, id, {
      expectedRevision: revision,
      designerId: t?.designerId ? String(t.designerId) : null,
      productionId: t?.productionId ? String(t.productionId) : null,
      [arg]: extra === "remove" ? null : extra,
    });
    return card(ctx, id, { notice: "Assignment saved" });
  }
  if (key === "types") {
    const types = await IssueType.find({ enabled: true })
      .sort({ sortOrder: 1 })
      .limit(40);
    return menu(
      types.length ? "Report an issue" : "No issue types enabled.",
      types.map((t) => [b(t.label.slice(0, 55), "type " + t._id)]),
    );
  }
  if (key === "type") {
    state.typeId = arg;
    return menu(
      "Severity",
      pairs(SEVERITIES.map((k) => b(humanStatus(k), "severity " + k))),
    );
  }
  if (key === "severity") {
    state.severity = arg;
    return display(
      ctx,
      "Reply with details for " +
        esc(order.orderNumber) +
        " or send without a note.",
      [[b("Report without note", "submitIssue")], [back]],
      { card: true, prompt: "issue" },
    );
  }
  if (key === "submitIssue") return saveIssue(ctx, "");
  if (key === "issues" || key === "issue") {
    assert(
      access.production && can(user, P["tracking.issue"].view),
      "Report access denied.",
      403,
    );
    const issues = await TrackingIssue.find({ orderId: id, status: "OPEN" })
      .sort({ createdAt: -1 })
      .limit(30);
    if (key === "issues")
      return menu(
        "Open issues",
        issues.map((i) => [
          b(
            i.typeSnapshot.label.slice(0, 40) + " · " + i.severity,
            "issue " + i._id,
          ),
        ]),
      );
    const i = issues.find((i) => String(i._id) === arg);
    assert(i, "Issue unavailable.", 404);
    if (i.attachments.length)
      await sendArtwork(client, s.chatId, { images: i.attachments });
    return menu(
      esc(
        i.typeSnapshot.label + " · " + i.reporter.name + "\n" + i.description,
      ),
      [
        [
          can(user, P["tracking.issue"].resolve) &&
            b("Resolve", "resolve " + arg),
          canManageIssueMedia(user, i) && b("Attach", "attach " + arg),
        ],
        ...i.attachments.map((f, n) => [
          b("Download " + (n + 1), "file " + f._id + " " + arg),
        ]),
      ],
      Boolean(i.attachments.length),
    );
  }
  if (key === "resolve") {
    await resolveIssue(user, id, arg, { expectedRevision: revision });
    return card(ctx, id, { notice: "Issue resolved" });
  }
  if (key === "when" && arg === "custom")
    return prompt(
      ctx,
      "callback",
      "Reply with YYYY-MM-DD HH:MM in Algiers time.",
    );
  if (key === "when") return schedule(ctx, callbackTime(arg));
  if (key === "act") {
    assert(
      (await availableActions(user, order, shipment)).includes(arg),
      "Action no longer available.",
      409,
    );
    if (arg === "AB")
      return menu("Call later · Algiers", [
        [b("30 minutes", "when 30"), b("1 hour", "when 60")],
        [
          +dayStart() + 15 * 3600000 > Date.now() &&
            b("Today 15:00", "when afternoon"),
          b("Tomorrow 09:00", "when tomorrow"),
        ],
        [b("Custom", "when custom")],
      ]);
    const yes = { X: "Y", AC: "AY", AX: "AZ", GR: "GR", C: "C" }[arg];
    if (yes)
      return menu(
        AUTO_PROMPTS[arg]?.text || "Confirm " + esc(ACTIONS[arg].label) + "?",
        [[b(ACTIONS[yes].label, "yes " + yes)]],
      );
  }
  if (key === "act" || key === "yes") {
    if (state.work)
      assert(
        await TelegramLease.exists({
          screenId: s._id,
          orderId: id,
          expiresAt: { $gt: new Date() },
        }),
        "Reservation expired. Restart Work mode.",
        409,
      );
    await executeAction(user, id, revision, arg);
    return saved(ctx, arg);
  }
  throw new AppError(expired);
}
async function saved(ctx, code) {
  const { screen: s, user } = ctx;
  const notice =
    "✓ Saved by " +
    user.name +
    " · " +
    new Date().toLocaleTimeString("en-GB", {
      timeZone: "Africa/Algiers",
      hour: "2-digit",
      minute: "2-digit",
    });
  const work = s.state.work;
  await card(ctx, s.orderId, { notice });
  if (work) return nextOrder(ctx, code);
}
export function callbackTime(arg, now = new Date()) {
  const start = +dayStart(now);
  return new Date(
    arg === "tomorrow"
      ? start + 33 * 3600000
      : arg === "afternoon"
        ? start + 15 * 3600000
        : +now + Number(arg) * 60000,
  );
}
async function schedule(ctx, when) {
  const { screen: s, user } = ctx;
  assert(+when > Date.now(), "Choose a future time in Algiers.");
  const access = await orderAccess(user, s.orderId);
  assert(access.automated, "Confirmation unavailable.", 403);
  if (s.state.work)
    assert(
      await TelegramLease.exists({
        screenId: s._id,
        orderId: s.orderId,
        expiresAt: { $gt: new Date() },
      }),
      "Reservation expired. Restart Work mode.",
      409,
    );
  assert(
    !(await TelegramLease.exists({
      orderId: s.orderId,
      userId: { $ne: user._id },
      expiresAt: { $gt: new Date() },
    })),
    "Another employee is working on this order.",
    409,
  );
  await recordContactOutcome(
    user,
    s.orderId,
    { status: "CALLBACK", callbackAt: when, revision: s.revision },
    "TELEGRAM",
  );
  return saved(ctx, "AB");
}
async function saveIssue(ctx, description) {
  const { screen: s, user } = ctx;
  assert(rights(user).track, "Tracking access denied.", 403);
  await createIssue(user, String(s.orderId), {
    expectedRevision: s.revision,
    typeId: s.state.typeId,
    severity: s.state.severity,
    description,
    requestId: randomUUID(),
  });
  return card(ctx, s.orderId, { notice: "Issue reported" });
}

export async function workspaceMessage(message, client) {
  if (!privateOwner(message, message.from)) return;
  const user = await resolveTelegramUser(message.from);
  if (!user) return;
  const chatId = message.chat.id;
  const s = await TelegramScreen.findOne({
    ...active(user, chatId),
    ...(message.replyId ? { messageId: message.replyId } : {}),
  }).sort({ updatedAt: -1 });
  if (!s?.prompt)
    return client.sendMessage({
      chatId,
      text: "Open /start to search, create a draft or upload an image.",
    });
  const ctx = { user, client, screen: s };
  const text = message.text?.trim();
  try {
    if (s.prompt === "upload") {
      assert(
        message.replyId === s.messageId,
        "Use Reply on the upload request to select the right order.",
      );
      await uploadFromChat(ctx, message);
      return await card(ctx, s.orderId, { notice: "Image saved" });
    }
    if (s.prompt === "draft" || s.prompt === "quick") {
      if (s.state.draftId)
        assert(
          await TelegramDraft.exists({
            ...active(user, chatId),
            _id: s.state.draftId,
            orderId: null,
          }),
          expired,
        );
      return await draft(
        ctx,
        s.prompt === "quick" ? text : "",
        message.photo || message.document ? photoFile(message) : null,
      );
    }
    assert(text, "Send a text reply.");
    if (s.prompt === "search") {
      s.state = {
        ...s.state,
        queue: s.state.queue || "search",
        page: 1,
        search: text.slice(0, 100),
      };
      return await list(ctx);
    }
    if (s.prompt === "issue" || s.prompt === "callback")
      assert(message.replyId === s.messageId, "Use Reply on the order prompt.");
    if (s.prompt === "issue") return await saveIssue(ctx, text);
    if (s.prompt === "callback") {
      assert(
        /^\d{4}-\d\d-\d\d [0-2]\d:[0-5]\d$/.test(text),
        "Use YYYY-MM-DD HH:MM.",
      );
      return await schedule(ctx, new Date(text.replace(" ", "T") + "+01:00"));
    }
    const [start, end] = text.split(/\s+/);
    const range = { period: "custom", start, end };
    reportingRange(range);
    if (s.prompt === "date") {
      s.state.filters = { ...s.state.filters, ...range };
      s.state.page = 1;
      return await list(ctx);
    }
    s.state.range = range;
    return await report(ctx);
  } catch (e) {
    await client.sendMessage({ chatId, text: esc(humanError(e)) });
  }
}
