// Standardized business milestones. Every custom stage maps to one, so
// reporting and integrations keep working whatever an organization names
// its stages.
export const MILESTONES = Object.freeze([
  "NEW",
  "CONFIRMED",
  "PAYMENT_VERIFIED",
  "IN_PROGRESS",
  "AWAITING_APPROVAL",
  "READY",
  "SHIPPED",
  "DELIVERED",
  "ACTIVATED",
  "COMPLETED",
  "CANCELLED",
  "RETURNED",
]);
export const TERMINAL_MILESTONES = Object.freeze(["DELIVERED", "ACTIVATED", "COMPLETED", "CANCELLED", "RETURNED"]);
export const PRODUCT_TYPES = Object.freeze(["PHYSICAL", "CUSTOMIZED", "DIGITAL", "SERVICE", "SUBSCRIPTION", "BUNDLE"]);

const stage = (key, name, milestone, extra = {}) => ({ key, name, milestone, ...extra });

// Predefined workflow templates. The customized-product template mirrors the
// existing Logix design/production engine (its stages map to the legacy
// tracking stages PREPARING, AT_PRODUCTION and READY_TO_SHIP).
export const WORKFLOW_TEMPLATES = Object.freeze([
  {
    key: "customized_physical",
    name: "Customized physical products",
    description: "Confirmation, design, production and shipping of made-to-order products.",
    productTypes: ["CUSTOMIZED", "PHYSICAL"],
    stages: [
      stage("new", "New order", "NEW"),
      stage("confirmation", "Confirmation", "CONFIRMED", { operationalRoles: ["SALES_CONFIRMATION"] }),
      stage("design", "Design", "IN_PROGRESS", { operationalRoles: ["DESIGNER", "PRODUCTION_MANAGER"], legacyStage: "PREPARING" }),
      stage("production", "Production", "IN_PROGRESS", { operationalRoles: ["PRODUCTION", "PRODUCTION_MANAGER"], legacyStage: "AT_PRODUCTION" }),
      stage("ready_to_ship", "Ready to ship", "READY", { requiresProof: true, legacyStage: "READY_TO_SHIP" }),
      stage("shipping", "Shipping", "SHIPPED"),
      stage("delivered", "Delivered", "DELIVERED"),
    ],
  },
  {
    key: "standard_ecommerce",
    name: "Standard e-commerce",
    description: "Confirm, pack and ship ready-made products.",
    productTypes: ["PHYSICAL"],
    stages: [
      stage("new", "New order", "NEW"),
      stage("confirmation", "Confirmation", "CONFIRMED"),
      stage("packing", "Packing", "READY"),
      stage("shipping", "Shipping", "SHIPPED"),
      stage("delivered", "Delivered", "DELIVERED"),
    ],
  },
  {
    key: "digital_subscription",
    name: "Digital subscriptions",
    description: "Verify payment, then activate access.",
    productTypes: ["DIGITAL", "SUBSCRIPTION"],
    stages: [
      stage("new", "New order", "NEW"),
      stage("payment_verification", "Payment verification", "PAYMENT_VERIFIED", { requiredFields: ["paymentReference"] }),
      stage("activation", "Subscription activation", "ACTIVATED"),
      stage("completed", "Completed", "COMPLETED"),
    ],
  },
  {
    key: "services",
    name: "Services",
    description: "Assign, deliver and get client approval.",
    productTypes: ["SERVICE"],
    stages: [
      stage("new", "New order", "NEW"),
      stage("assigned", "Assigned", "CONFIRMED", { requiresAssignee: true }),
      stage("in_progress", "In progress", "IN_PROGRESS", { deadlineHours: 72 }),
      stage("client_approval", "Client approval", "AWAITING_APPROVAL", { requiresApproval: true }),
      stage("completed", "Completed", "COMPLETED"),
    ],
  },
]);

export const workflowTemplate = (key) => WORKFLOW_TEMPLATES.find((t) => t.key === key);

// Allowed transitions: the explicit list of a stage, or the next stage plus
// cancellation from any non-terminal stage.
export function allowedTransitions(definition, fromKey) {
  const stages = definition.stages || [];
  const index = stages.findIndex((s) => s.key === fromKey);
  if (index < 0) return [];
  const from = stages[index];
  if (TERMINAL_MILESTONES.includes(from.milestone)) return [];
  const explicit = from.transitions?.length ? from.transitions : stages[index + 1] ? [stages[index + 1].key] : [];
  return [...new Set([...explicit, "cancelled"])];
}
