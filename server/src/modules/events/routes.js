import { Router } from "express";
import { z } from "zod";
import { randomBytes } from "node:crypto";
import { assert } from "../../errors.js";
import { P, requirePermission } from "../../authorization.js";
import { audit } from "../../models/security.js";
import { objectId } from "../../services/filters.js";
import { encryptCredentials } from "../../services/delivery/credentials.js";
import { Automation, AutomationRun, DomainEvent, EVENT_TYPES, CONDITION_OPERATORS } from "./model.js";
import { assertPublicTarget } from "./worker.js";
import { moduleEnabled } from "../../../../shared/modules.js";

export const automationRoutes = Router();
const r = automationRoutes;
r.use((req, _res, next) => {
  assert(moduleEnabled(req.organization, "automations"), "This module is not enabled for your organization.", 403, "MODULE_DISABLED");
  next();
});
const view = requirePermission(P.automations.view, P.automations.manage);
const manage = requirePermission(P.automations.manage);

const action = z.discriminatedUnion("type", [
  z.object({ type: z.literal("WEBHOOK"), config: z.object({ url: z.string().url().max(500) }).strict() }),
  z.object({ type: z.literal("TELEGRAM_MESSAGE"), config: z.object({ destinationId: z.string().regex(/^[a-f\d]{24}$/i), text: z.string().max(1000).optional() }).strict() }),
  z.object({ type: z.literal("META_CONVERSION"), config: z.object({ milestone: z.string().regex(/^[A-Z_]{2,40}$/) }).strict() }),
  z.object({ type: z.literal("ASSIGN_MEMBER"), config: z.object({ userId: z.string().regex(/^[a-f\d]{24}$/i) }).strict() }),
  z.object({ type: z.literal("ORDER_NOTE"), config: z.object({ text: z.string().trim().min(1).max(1000) }).strict() }),
]);
const input = z
  .object({
    name: z.string().trim().min(2).max(120),
    trigger: z.enum(EVENT_TYPES),
    conditions: z
      .array(z.object({ field: z.string().regex(/^(event|order)\.[a-zA-Z0-9_.]{1,78}$/), operator: z.enum(CONDITION_OPERATORS), value: z.unknown().optional() }).strict())
      .max(10)
      .default([]),
    actions: z.array(action).min(1).max(10),
    active: z.boolean().optional(),
  })
  .strict();

const present = (a) => ({
  ...a,
  actions: a.actions.map((x) => ({ type: x.type, config: { ...x.config, encryptedSecret: undefined, hasSecret: Boolean(x.config?.encryptedSecret) } })),
});

// Webhook actions get a signing secret, shown once at creation.
async function prepareActions(actions, previous = []) {
  const secrets = [];
  const prepared = [];
  for (const [i, a] of actions.entries()) {
    if (a.type !== "WEBHOOK") {
      prepared.push(a);
      continue;
    }
    await assertPublicTarget(a.config.url).catch((e) => assert(false, e.publicMessage || "Invalid webhook URL."));
    const kept = previous[i]?.type === "WEBHOOK" && previous[i].config?.encryptedSecret;
    if (kept) prepared.push({ type: a.type, config: { ...a.config, encryptedSecret: kept } });
    else {
      const secret = randomBytes(24).toString("hex");
      secrets.push({ index: i, secret });
      prepared.push({ type: a.type, config: { ...a.config, encryptedSecret: encryptCredentials({ secret }) } });
    }
  }
  return { prepared, secrets };
}

r.get("/", view, async (_req, res) => res.json((await Automation.find().sort({ createdAt: -1 }).lean()).map(present)));
r.get("/meta", view, (_req, res) => res.json({ triggers: EVENT_TYPES, operators: CONDITION_OPERATORS, actions: action.options.map((o) => o.shape.type.value) }));
r.get("/runs", view, async (req, res) => {
  const filter = req.query.automationId ? { automationId: objectId(String(req.query.automationId)) } : {};
  res.json(await AutomationRun.find(filter).sort({ createdAt: -1 }).limit(100).lean());
});
r.get("/events", view, async (_req, res) =>
  res.json(await DomainEvent.find().sort({ createdAt: -1 }).limit(100).select("-data").lean()),
);
r.post("/", manage, async (req, res) => {
  const data = input.parse(req.body);
  const { prepared, secrets } = await prepareActions(data.actions);
  const automation = await Automation.create({ ...data, actions: prepared, createdBy: req.actor, updatedBy: req.actor });
  await audit(req.actor, "AUTOMATION_CREATED", "Automation", automation._id, undefined, { trigger: data.trigger, actions: data.actions.map((a) => a.type) });
  res.status(201).json({ ...present(automation.toObject()), secrets });
});
r.patch("/:id", manage, async (req, res) => {
  const automation = await Automation.findById(objectId(req.params.id));
  assert(automation, "Automation not found", 404);
  const data = input.partial().parse(req.body);
  let secrets = [];
  if (data.actions) {
    const result = await prepareActions(data.actions, automation.actions.map((a) => a.toObject?.() || a));
    data.actions = result.prepared;
    secrets = result.secrets;
  }
  Object.assign(automation, data, { updatedBy: req.actor });
  await automation.save();
  await audit(req.actor, "AUTOMATION_UPDATED", "Automation", automation._id, undefined, { active: automation.active });
  res.json({ ...present(automation.toObject()), secrets });
});
r.delete("/:id", manage, async (req, res) => {
  const deleted = await Automation.deleteOne({ _id: objectId(req.params.id) });
  assert(deleted.deletedCount, "Automation not found", 404);
  await audit(req.actor, "AUTOMATION_DELETED", "Automation", req.params.id);
  res.status(204).end();
});
