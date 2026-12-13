// Business templates recommend a starting configuration during onboarding.
// They are editable defaults, not limits: every module, role and workflow
// remains available to every organization afterwards.
export const BUSINESS_TEMPLATES = Object.freeze([
  {
    key: "ecommerce",
    label: "E-commerce",
    description: "Physical products sold online, confirmed by phone and shipped.",
    modules: ["confirmation", "delivery", "marketing"],
    roles: ["owner", "admin", "operations_manager", "sales_agent", "confirmation_agent", "viewer"],
    workflows: ["standard_ecommerce"],
    productTypes: ["PHYSICAL"],
  },
  {
    key: "manufacturing",
    label: "Manufacturing & customized products",
    description: "Made-to-order products with design and production stages.",
    modules: ["confirmation", "design", "production", "delivery", "marketing"],
    roles: ["owner", "admin", "operations_manager", "sales_agent", "confirmation_agent", "production_agent", "viewer"],
    workflows: ["customized_physical"],
    productTypes: ["CUSTOMIZED", "PHYSICAL"],
  },
  {
    key: "digital",
    label: "Digital products",
    description: "Downloads, licences and digital goods without shipping.",
    modules: ["marketing"],
    roles: ["owner", "admin", "sales_agent", "marketing_manager", "viewer"],
    workflows: ["digital_subscription"],
    productTypes: ["DIGITAL"],
  },
  {
    key: "subscription",
    label: "Subscription business",
    description: "Recurring plans with activation and renewal.",
    modules: ["subscriptions", "marketing"],
    roles: ["owner", "admin", "sales_agent", "finance_manager", "viewer"],
    workflows: ["digital_subscription"],
    productTypes: ["SUBSCRIPTION"],
  },
  {
    key: "services",
    label: "Services & agencies",
    description: "Client work assigned to team members and approved by clients.",
    modules: ["automations"],
    roles: ["owner", "admin", "operations_manager", "sales_agent", "finance_manager", "viewer"],
    workflows: ["services"],
    productTypes: ["SERVICE"],
  },
  {
    key: "retail",
    label: "Retail",
    description: "Store and counter sales with optional delivery.",
    modules: ["directSales", "delivery"],
    roles: ["owner", "admin", "sales_agent", "finance_manager", "viewer"],
    workflows: ["standard_ecommerce"],
    productTypes: ["PHYSICAL"],
  },
  {
    key: "mixed",
    label: "Mixed business",
    description: "Several business models and brands under one organization.",
    modules: ["confirmation", "design", "production", "delivery", "subscriptions", "directSales", "marketing", "partnerships"],
    roles: ["owner", "admin", "operations_manager", "sales_agent", "confirmation_agent", "production_agent", "finance_manager", "marketing_manager", "viewer"],
    workflows: ["customized_physical", "standard_ecommerce", "digital_subscription", "services"],
    productTypes: ["PHYSICAL", "CUSTOMIZED", "DIGITAL", "SERVICE", "SUBSCRIPTION"],
  },
]);

export const businessTemplate = (key) => BUSINESS_TEMPLATES.find((t) => t.key === key);
