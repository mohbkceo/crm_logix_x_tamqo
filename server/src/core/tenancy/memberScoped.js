import mongoose from "mongoose";
import { activeOrganizationId } from "./context.js";
import { isLegacyOrganization } from "./legacy.js";

// User accounts and sessions are global: one account can belong to several
// organizations. Inside an organization context they are visible only when
// the account is a member of that organization, so the existing employee
// administration, assignment pickers and reports never list foreign people.
const QUERY_OPERATIONS = [
  "countDocuments",
  "deleteMany",
  "deleteOne",
  "distinct",
  "find",
  "findOne",
  "findOneAndDelete",
  "findOneAndUpdate",
  "updateMany",
  "updateOne",
];

const memberIds = (organizationId, session) =>
  mongoose
    .model("Membership")
    .distinct("userId", { organizationId })
    .session(session || null);

export function memberScoped(schema, { field = "_id" } = {}) {
  schema.pre(QUERY_OPERATIONS, async function scopeToMembers() {
    const organizationId = activeOrganizationId();
    if (!organizationId) return;
    const ids = await memberIds(organizationId, this.getOptions().session);
    this.and([{ [field]: { $in: ids } }]);
  });
  schema.pre("aggregate", async function scopeAggregateToMembers() {
    const organizationId = activeOrganizationId();
    if (!organizationId) return;
    const ids = await memberIds(organizationId, this.options.session);
    this.pipeline().unshift({ $match: { [field]: { $in: ids } } });
  });
}

// An account created inside an organization (the legacy employee
// administration) joins that organization. Legacy members keep reading
// their role, permissions and business access from the User record.
export function joinsActiveOrganization(schema) {
  schema.pre("save", function rememberNew() {
    this.$locals.joinOrganization = this.isNew ? activeOrganizationId() : null;
  });
  schema.post("save", async function createMembership(doc) {
    const organizationId = doc.$locals.joinOrganization;
    if (!organizationId) return;
    doc.$locals.joinOrganization = null;
    await mongoose.model("Membership").updateOne(
      { userId: doc._id, organizationId },
      {
        $setOnInsert: {
          status: "ACTIVE",
          inheritUserGrants: isLegacyOrganization(organizationId),
          allBrands: true,
          joinedAt: new Date(),
        },
      },
      { upsert: true, session: doc.$session() || undefined },
    );
  });
}
