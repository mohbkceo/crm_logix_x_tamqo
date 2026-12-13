import { Router } from "express";
import { z } from "zod";
import { assert } from "../../errors.js";
import { P, requirePermission, requireOwnOrAll } from "../../authorization.js";
import { audit } from "../../models/security.js";
import { Order } from "../../models/index.js";
import { transaction } from "../../services/orderService.js";
import { objectId } from "../../services/filters.js";
import { Workflow } from "./model.js";
import { currentWorkflows, saveWorkflowVersion, installWorkflowTemplates, transitionOrder, WORKFLOW_TEMPLATES } from "./service.js";
import { MILESTONES, PRODUCT_TYPES, allowedTransitions } from "../../../../shared/workflows.js";
import { OPERATIONAL_ROLES } from "../../../../shared/tracking.js";

export const workflowRoutes = Router();
const r = workflowRoutes;
const view = requirePermission(P.workflows.view, P.workflows.manage);
const manage = requirePermission(P.workflows.manage);

const stageInput = z
  .object({
    key: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/),
    name: z.string().trim().min(1).max(80),
    milestone: z.enum(MILESTONES),
    operationalRoles: z.array(z.enum(OPERATIONAL_ROLES)).optional(),
    roleKeys: z.array(z.string().max(40)).max(20).optional(),
    teamId: z.string().regex(/^[a-f\d]{24}$/i).nullish(),
    requiredFields: z.array(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/)).max(10).optional(),
    requiresProof: z.boolean().optional(),
    requiresApproval: z.boolean().optional(),
    requiresAssignee: z.boolean().optional(),
    deadlineHours: z.number().int().min(1).max(8760).nullish(),
    transitions: z.array(z.string().max(40)).max(20).optional(),
    legacyStage: z.string().max(40).optional(),
  })
  .strict();
const definitionInput = z
  .object({
    name: z.string().trim().min(2).max(100),
    description: z.string().trim().max(500).optional(),
    productTypes: z.array(z.enum(PRODUCT_TYPES)).optional(),
    brandCodes: z.array(z.string().trim().toUpperCase()).max(50).optional(),
    stages: z.array(stageInput).min(2).max(20),
    active: z.boolean().optional(),
  })
  .strict();

r.get("/templates", view, (_req, res) => res.json(WORKFLOW_TEMPLATES));
r.get("/", view, async (_req, res) => res.json(await currentWorkflows()));
r.get("/:key/versions", view, async (req, res) =>
  res.json(await Workflow.find({ key: String(req.params.key) }).sort({ version: -1 }).lean()),
);
r.post("/install", manage, async (req, res) => {
  const keys = z.array(z.enum(WORKFLOW_TEMPLATES.map((t) => t.key))).min(1).parse(req.body?.templates);
  await installWorkflowTemplates(keys, req.actor);
  await audit(req.actor, "WORKFLOWS_INSTALLED", "Workflow", keys.join(","));
  res.status(201).json(await currentWorkflows());
});
r.post("/", manage, async (req, res) => {
  const key = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/).parse(req.body?.key);
  assert(!(await Workflow.exists({ key })), "A workflow with this key already exists.", 409);
  const definition = definitionInput.parse(req.body.definition);
  const created = await transaction((session) => saveWorkflowVersion(key, definition, req.actor, session));
  await audit(req.actor, "WORKFLOW_CREATED", "Workflow", created._id, undefined, { key });
  res.status(201).json(created);
});
// Saving creates a new version; orders keep the version they started on.
r.put("/:key", manage, async (req, res) => {
  const key = String(req.params.key);
  assert(await Workflow.exists({ key, current: true }), "Workflow not found", 404);
  const definition = definitionInput.parse(req.body);
  const created = await transaction((session) => saveWorkflowVersion(key, definition, req.actor, session));
  await audit(req.actor, "WORKFLOW_VERSIONED", "Workflow", created._id, undefined, { key, version: created.version });
  res.json(created);
});

// Order workflow state and transitions ---------------------------------------
async function readableOrder(req) {
  const order = await Order.findById(objectId(req.params.orderId)).lean();
  assert(order && !order.deletedAt, "Order not found", 404);
  requireOwnOrAll(req.user, order, P.orders.viewOwn, P.orders.viewAll);
  return order;
}
r.get("/orders/:orderId", async (req, res) => {
  const order = await readableOrder(req);
  assert(order.workflow?.workflowId, "This order does not use a configurable workflow.", 404);
  const definition = await Workflow.findById(order.workflow.workflowId).lean();
  res.json({ state: order.workflow, definition, allowed: definition ? allowedTransitions(definition, order.workflow.stage) : [], revision: order.revision });
});
r.post("/orders/:orderId/transition", async (req, res) => {
  await readableOrder(req);
  const input = z
    .object({
      to: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/),
      note: z.string().trim().max(1000).optional(),
      proof: z.string().trim().max(1000).optional(),
      fields: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/), z.union([z.string().max(500), z.number(), z.boolean()])).optional(),
      assigneeId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
      revision: z.number().int().min(0).optional(),
    })
    .strict()
    .parse(req.body);
  const assignee = input.assigneeId ? await memberActor(input.assigneeId) : undefined;
  const order = await transaction((session) => transitionOrder(objectId(req.params.orderId), { ...input, assignee }, req.user, req.actor, session));
  res.json({ state: order.workflow, status: order.status, fulfillmentStatus: order.fulfillmentStatus, revision: order.revision });
});

async function memberActor(userId) {
  const { User } = await import("../../models/security.js");
  // User queries are restricted to members of the current organization.
  const user = await User.findById(userId).select("name").lean();
  assert(user, "Member not found", 404);
  return { userId: user._id, name: user.name };
}
