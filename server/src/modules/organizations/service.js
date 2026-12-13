import mongoose from "mongoose";
import { assert } from "../../errors.js";
import { Organization, Brand, Location, Role, Membership, Team } from "../../core/tenancy/models.js";
import { withOrganization, runUnscoped } from "../../core/tenancy/context.js";
import { User, Session } from "../../models/security.js";
import { OrderSource, Wilaya } from "../../models/index.js";
import { Plan, PlatformSetting } from "../../platform/models.js";
import { WILAYAS } from "../../seed.js";
import { ROLE_TEMPLATES, roleTemplate } from "../../../../shared/roleTemplates.js";
import { BUSINESS_TEMPLATES, businessTemplate } from "../../../../shared/businessTemplates.js";
import { OPTIONAL_MODULES } from "../../../../shared/modules.js";
import { installWorkflowTemplates } from "../workflows/service.js";
import { DeliveryAgency } from "../../models/delivery.js";

export const slugify = (value) =>
  String(value || "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "organization";

export const brandCodeFrom = (value) =>
  (String(value || "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/^(\d)/, "B_$1")
    .slice(0, 30) || "MAIN").padEnd(2, "_");

async function uniqueSlug(base) {
  const root = slugify(base);
  for (let i = 0; i < 50; i++) {
    const slug = i ? `${root}-${i + 1}` : root;
    if (!(await Organization.exists({ slug }))) return slug;
  }
  return `${root}-${new mongoose.Types.ObjectId().toString().slice(-6)}`;
}

export async function planFor(key) {
  return runUnscoped(() => Plan.findOne({ key, active: true }).lean());
}

// Creates an organization from a business template: brand, location,
// default roles, owner membership, order source, workflows and (for
// physical businesses) the shipping territories. Templates only recommend;
// every module, role and workflow stays editable afterwards.
export async function createOrganization(account, input) {
  const template = businessTemplate(input.businessModel);
  assert(template, "Select a business model.");
  const settings = await PlatformSetting.findById("platform").lean();
  const plan = await planFor(settings?.defaultPlanKey || "standard");
  assert(plan, "No subscription plan is available. Contact the platform administrator.", 409);
  const modules = (input.modules ?? template.modules).filter(
    (m) => OPTIONAL_MODULES.includes(m) && plan.modules.includes(m),
  );
  const actor = { userId: account._id, name: account.name };
  const organization = await Organization.create({
    name: input.name,
    slug: await uniqueSlug(input.name),
    businessModel: template.key,
    modules,
    planKey: plan.key,
    currency: input.currency || "DZD",
    timezone: input.timezone || "Africa/Algiers",
    country: input.country || "DZ",
    createdBy: actor,
  });
  try {
    await withOrganization(organization._id, async () => {
      const brandName = input.brandName || input.name;
      await Brand.create({ name: brandName, code: brandCodeFrom(input.brandCode || brandName), isDefault: true });
      await Location.create({ name: "Head office", type: "OFFICE" });
      const roleKeys = [...new Set(["owner", "admin", ...template.roles])];
      const roles = await Role.create(
        roleKeys.map((key) => {
          const t = roleTemplate(key);
          return {
            key,
            name: t.name,
            description: t.description,
            permissions: t.permissions,
            operationalRoles: t.operationalRoles || [],
            template: key,
            owner: Boolean(t.owner),
            system: true,
          };
        }),
      );
      const owner = roles.find((r) => r.key === "owner");
      await Membership.create({
        userId: account._id,
        organizationId: organization._id,
        roleId: owner._id,
        allBrands: true,
        status: "ACTIVE",
      });
      await OrderSource.create({ name: "Manual", isDefault: true });
      await installWorkflowTemplates(template.workflows);
      if (template.productTypes.some((t) => ["PHYSICAL", "CUSTOMIZED"].includes(t))) {
        await seedTerritories();
        await DeliveryAgency.create({
          name: "Manual delivery",
          code: "MANUAL",
          businesses: [brandCodeFrom(input.brandCode || brandName)],
          integrationType: "MANUAL",
          apiProvider: "MANUAL",
          createdBy: actor,
        });
      }
      await Team.create({ name: "Operations" });
    });
  } catch (error) {
    // Roll back a partially created organization: it is not usable yet.
    await removeEmptyOrganization(organization._id);
    throw error;
  }
  await selectOrganization(account, null, organization._id);
  return organization;
}

// Shipping territories for physical-product businesses in Algeria. Prices
// are editable starting rates, used only when no agency rate exists.
async function seedTerritories() {
  await Wilaya.create(
    WILAYAS.map(([agencyId, name, homeShippingPrice, deskShippingPrice]) => ({
      agencyId,
      name,
      homeShippingPrice,
      deskShippingPrice,
      active: homeShippingPrice > 0 || deskShippingPrice > 0,
    })),
  );
}

async function removeEmptyOrganization(organizationId) {
  await runUnscoped(async () => {
    for (const name of mongoose.modelNames())
      if (mongoose.model(name).schema.path("organizationId") && name !== "Membership")
        await mongoose.model(name).deleteMany({ organizationId });
    await Membership.deleteMany({ organizationId });
    await Organization.deleteOne({ _id: organizationId });
  });
}

export async function selectOrganization(account, session, organizationId) {
  await runUnscoped(async () => {
    if (session) await Session.updateOne({ _id: session._id }, { $set: { organizationId } });
    await User.updateOne({ _id: account._id }, { $set: { lastOrganizationId: organizationId } });
  });
}

export { ROLE_TEMPLATES, BUSINESS_TEMPLATES };
