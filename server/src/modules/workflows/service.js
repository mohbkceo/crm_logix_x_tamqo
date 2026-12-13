import { assert } from "../../errors.js";
import { Workflow } from "./model.js";
import { Order, OrderEvent, Shipment } from "../../models/index.js";
import { P, can } from "../../../../shared/permissions.js";
import { WORKFLOW_TEMPLATES, workflowTemplate, allowedTransitions, TERMINAL_MILESTONES } from "../../../../shared/workflows.js";
import { publishEvent } from "../events/service.js";

// Installs predefined workflow templates (version 1) that the organization
// does not have yet.
export async function installWorkflowTemplates(keys = [], actor) {
  for (const key of keys) {
    const t = workflowTemplate(key);
    if (!t || (await Workflow.exists({ key }))) continue;
    await Workflow.create({
      key: t.key,
      version: 1,
      name: t.name,
      description: t.description,
      productTypes: t.productTypes,
      stages: t.stages,
      template: t.key,
      current: true,
      createdBy: actor,
    });
  }
}

export const currentWorkflows = () => Workflow.find({ current: true }).sort({ name: 1 }).lean();

// A new version replaces the current one; earlier versions stay readable and
// keep governing the orders that started on them.
export async function saveWorkflowVersion(key, definition, actor, session) {
  validateDefinition(definition);
  const current = await Workflow.findOne({ key, current: true }).session(session);
  const version = current ? current.version + 1 : 1;
  if (current) {
    const updated = await Workflow.updateOne(
      { _id: current._id, current: true },
      { $set: { current: false } },
      { session },
    );
    assert(updated.modifiedCount === 1, "This workflow changed. Reload and try again.", 409);
  }
  const [created] = await Workflow.create(
    [{ ...definition, key, version, current: true, template: current?.template, createdBy: actor }],
    { session },
  );
  return created;
}

function validateDefinition(definition) {
  const keys = definition.stages.map((s) => s.key);
  assert(new Set(keys).size === keys.length, "Stage keys must be unique.");
  assert(!keys.includes("cancelled"), '"cancelled" is reserved.');
  assert(definition.stages[0].milestone === "NEW", "The first stage must use the NEW milestone.");
  for (const stage of definition.stages)
    for (const target of stage.transitions || [])
      assert(keys.includes(target) || target === "cancelled", `Unknown transition target: ${target}`);
}

// The workflow of a new order: the first current, active workflow covering
// the product types and brands of its items.
export async function workflowForItems(items, session) {
  const types = new Set(items.map((i) => i.productType).filter(Boolean));
  const brands = new Set(items.map((i) => i.business));
  const workflows = await Workflow.find({ current: true, active: true }).sort({ createdAt: 1 }).session(session || null).lean();
  return (
    workflows.find(
      (w) =>
        (!w.productTypes?.length || [...types].every((t) => w.productTypes.includes(t))) &&
        (!w.brandCodes?.length || [...brands].every((b) => w.brandCodes.includes(b))),
    ) || null
  );
}

export function initialWorkflowState(workflow, actor) {
  const first = workflow.stages[0];
  const now = new Date();
  return {
    workflowId: workflow._id,
    key: workflow.key,
    version: workflow.version,
    stage: first.key,
    milestone: first.milestone,
    stageEnteredAt: now,
    dueAt: first.deadlineHours ? new Date(+now + first.deadlineHours * 3600000) : undefined,
    fields: {},
    history: [{ to: first.key, milestone: first.milestone, at: now, actor }],
  };
}

// Commercial status and fulfillment status follow the standardized
// milestones so reports, delivery and integrations keep their meaning.
const STATUS_FOR_MILESTONE = {
  CONFIRMED: "CONFIRMED",
  PAYMENT_VERIFIED: "CONFIRMED",
  IN_PROGRESS: "PREPARING",
  AWAITING_APPROVAL: "PREPARING",
  READY: "READY_TO_SHIP",
  SHIPPED: "SHIPPED",
  DELIVERED: "DELIVERED",
  ACTIVATED: "DELIVERED",
  COMPLETED: "DELIVERED",
  CANCELLED: "CANCELLED",
  RETURNED: "RETURNED",
};
const STATUS_ORDER = ["NEW", "CONFIRMED", "PREPARING", "READY_TO_SHIP", "SHIPPED", "DELIVERED"];
const FULFILLMENT_FOR_MILESTONE = {
  NEW: "UNFULFILLED",
  CONFIRMED: "UNFULFILLED",
  PAYMENT_VERIFIED: "UNFULFILLED",
  IN_PROGRESS: "IN_PROGRESS",
  AWAITING_APPROVAL: "IN_PROGRESS",
  READY: "READY",
  SHIPPED: "SHIPPED",
  DELIVERED: "FULFILLED",
  ACTIVATED: "FULFILLED",
  COMPLETED: "FULFILLED",
  CANCELLED: "CANCELLED",
  RETURNED: "RETURNED",
};
export const fulfillmentStatusFor = (milestone) => FULFILLMENT_FOR_MILESTONE[milestone] || "UNFULFILLED";

function nextStatus(current, milestone) {
  const target = STATUS_FOR_MILESTONE[milestone];
  if (!target || target === current) return null;
  if (["CANCELLED", "RETURNED"].includes(target)) return target;
  // Status only moves forward; a workflow loop never reopens a delivered order.
  return STATUS_ORDER.indexOf(target) > STATUS_ORDER.indexOf(current) ? target : null;
}

const CANCELLED_STAGE = { key: "cancelled", name: "Cancelled", milestone: "CANCELLED" };

export async function transitionOrder(orderId, input, user, actor, session) {
  const order = await Order.findById(orderId).session(session);
  assert(order && !order.deletedAt, "Order not found", 404);
  assert(order.workflow?.workflowId, "This order does not use a configurable workflow.", 409);
  assert(input.revision === undefined || input.revision === order.revision, "This order changed. Reload and try again.", 409);
  const definition = await Workflow.findById(order.workflow.workflowId).session(session).lean();
  assert(definition, "The workflow version of this order no longer exists.", 409);
  const from = definition.stages.find((s) => s.key === order.workflow.stage) || CANCELLED_STAGE;
  assert(allowedTransitions(definition, from.key).includes(input.to), `Cannot move from ${from.name} to ${input.to}.`, 409);
  const to = input.to === "cancelled" ? CANCELLED_STAGE : definition.stages.find((s) => s.key === input.to);
  authorizeStage(user, from, order);
  const fields = { ...(order.workflow.fields || {}), ...(input.fields || {}) };
  for (const field of to.requiredFields || [])
    assert(fields[field] != null && String(fields[field]).trim() !== "", `${field} is required for ${to.name}.`);
  assert(!to.requiresProof || input.proof, `${to.name} requires a proof or attachment.`);
  const assignee = input.assignee || order.workflow.assignee;
  assert(!to.requiresAssignee || assignee?.userId, `${to.name} requires an assigned member.`);
  if (to.milestone === "CANCELLED") {
    // Same courier safety as the order cancellation: never cancel an order
    // whose parcel request is in flight or was sent to a courier.
    const shipment = await Shipment.findOne({ orderId: order._id }).session(session);
    assert(!(shipment?.lockUntil > new Date()), "A courier request is in progress. Wait and reconcile before cancelling.", 409);
    assert(!shipment?.creationAttemptedAt, "This order has a courier parcel. Cancel it with the courier first, then use Cancel order.", 409);
  }
  if (from.requiresApproval)
    assert(can(user, P.workflows.manage) || can(user, P.orders.updateAll), "Approval required from a manager.", 403);

  const now = new Date();
  const status = nextStatus(order.status, to.milestone);
  const update = {
    $set: {
      "workflow.stage": to.key,
      "workflow.milestone": to.milestone,
      "workflow.stageEnteredAt": now,
      "workflow.dueAt": to.deadlineHours ? new Date(+now + to.deadlineHours * 3600000) : null,
      "workflow.fields": fields,
      ...(assignee ? { "workflow.assignee": assignee } : {}),
      fulfillmentStatus: fulfillmentStatusFor(to.milestone),
      lastUpdatedBy: actor,
      ...(status ? { status } : {}),
    },
    $push: {
      "workflow.history": { from: from.key, to: to.key, milestone: to.milestone, at: now, actor, note: input.note, proof: input.proof },
      ...(status ? { statusHistory: { status, at: now, actor } } : {}),
    },
    $inc: { revision: 1 },
  };
  const updated = await Order.findOneAndUpdate({ _id: order._id, revision: order.revision }, update, { new: true, session });
  assert(updated, "This order changed. Reload and try again.", 409);
  await OrderEvent.create(
    [{ orderId: order._id, kind: "STATUS", type: "WORKFLOW_STAGE", fromStatus: from.key, toStatus: to.key, actor, message: input.note, data: { milestone: to.milestone } }],
    { session },
  );
  await publishEvent("workflow.stage.changed", { orderId: order._id, data: { from: from.key, to: to.key, milestone: to.milestone } }, session);
  if (status === "CONFIRMED") await publishEvent("order.confirmed", { orderId: order._id }, session);
  if (status === "CANCELLED") await publishEvent("order.cancelled", { orderId: order._id }, session);
  if (to.milestone === "ACTIVATED") await publishEvent("subscription.activated", { orderId: order._id }, session);
  if (TERMINAL_MILESTONES.includes(to.milestone) && !["CANCELLED", "RETURNED"].includes(to.milestone))
    await publishEvent("fulfillment.completed", { orderId: order._id }, session);
  return updated;
}

function authorizeStage(user, stage, order) {
  const roles = stage.operationalRoles || [];
  const byRole = roles.length && roles.some((r) => user.operationalRoles?.includes(r));
  const byKey = stage.roleKeys?.length && stage.roleKeys.includes(user.organizationRole?.key);
  const assigned = order.workflow.assignee?.userId && String(order.workflow.assignee.userId) === String(user._id);
  const manager = can(user, P.workflows.manage) || can(user, P.orders.updateAll);
  const restricted = roles.length || stage.roleKeys?.length;
  assert(
    manager || byRole || byKey || assigned || (!restricted && (can(user, P.orders.updateOwn) && String(order.createdBy?.userId) === String(user._id))),
    "You are not authorized to move orders out of this stage.",
    403,
  );
}

export { WORKFLOW_TEMPLATES };
