import mongoose from "mongoose";
import { Session } from "../models/security.js";
import { assert } from "../errors.js";
import { modules, roles } from "../../../shared/platform.js";

const { Schema, model } = mongoose;
const id = Schema.Types.ObjectId;
export const Account = model(
  "PlatformAccount",
  new Schema(
    {
      name: String,
      email: { type: String, unique: true },
      passwordHash: { type: String, select: false },
      disabled: Boolean,
    },
    { timestamps: true },
  ),
);
export const Login = model("PlatformLogin", Session.schema.clone());
export const Organization = model(
  "Organization",
  new Schema(
    {
      name: String,
      template: String,
      writeRevision: { type: Number, select: false },
      currency: String,
      modules: [String],
      entitlements: { type: [String], default: () => [...modules] },
      status: { type: String, default: "active" },
      legacy: Boolean,
      plan: { type: String, default: "Standard" },
    },
    { timestamps: true },
  ),
);
export function owned(name, fields, unique = []) {
  const schema = new Schema(
    {
      organizationId: {
        type: id,
        immutable: true,
        required: true,
        index: true,
      },
      ...fields,
    },
    { timestamps: true, optimisticConcurrency: true, strict: "throw" },
  );
  for (const keys of unique)
    schema.index({ organizationId: 1, ...keys }, { unique: true });
  return model("Tenant" + name, schema);
}
export const Member = owned(
  "Member",
  {
    userId: id,
    name: String,
    role: String,
    teamId: id,
    legacyAccess: Object,
    disabled: Boolean,
  },
  [{ userId: 1 }],
);
export const Role = owned(
  "Role",
  { name: String, permissions: [String], scope: String, brandIds: [id] },
  [{ name: 1 }],
);
export const Brand = owned("Brand", { name: String }, [{ name: 1 }]);
export const Location = owned("Location", { name: String }, [{ name: 1 }]);
export const Team = owned("Team", { name: String }, [{ name: 1 }]);
export const Invitation = owned("Invitation", {
  email: String,
  role: String,
  teamId: id,
  digest: { type: String, select: false, unique: true },
  expiresAt: Date,
  acceptedAt: Date,
});
export const Activity = owned("Activity", {
  actorId: id,
  action: String,
  resourceId: id,
});
export function store(organizationId, session = null) {
  assert(
    organizationId instanceof mongoose.Types.ObjectId,
    "Missing organization",
    403,
  );
  const where = (filter) => ({ ...filter, organizationId });
  return {
    one: (Model, filter) => Model.findOne(where(filter)).session(session),
    list: (Model, filter = {}) =>
      Model.find(where(filter)).session(session).sort({ _id: -1 }),
    async get(Model, _id, filter = {}) {
      const doc = await Model.findOne(where({ ...filter, _id })).session(
        session,
      );
      assert(doc, "Resource not found", 404);
      return doc;
    },
    async create(Model, data) {
      const [doc] = await Model.create([where(data)], { session });
      return doc;
    },
    aggregate: (Model, pipeline) =>
      Model.aggregate([{ $match: { organizationId } }, ...pipeline]).session(
        session,
      ),
  };
}
// Make module switches, permission changes and new orders conflict on the
// same document. A retried transaction must resolve membership and policy again.
export async function guardWrite(organization, session) {
  if (!session) return;
  const result = await Organization.updateOne(
    { _id: organization._id, status: "active", legacy: { $ne: true } },
    { $inc: { writeRevision: 1 } },
    { session, timestamps: false },
  );
  assert(result.matchedCount, "Workspace unavailable", 403);
}
export async function context(userId, requested, session) {
  const organization = await Organization.findOne({
    _id: requested,
    legacy: { $ne: true },
    status: "active",
  }).session(session);
  assert(organization, "Workspace unavailable", 403);
  const db = store(organization._id, session);
  const member = await db.one(Member, { userId, disabled: { $ne: true } });
  assert(member, "Workspace unavailable", 403);
  const role = Object.hasOwn(roles, member.role)
    ? { permissions: roles[member.role], scope: "organization" }
    : await db.one(Role, { name: member.role });
  assert(role, "Role unavailable", 403);
  await guardWrite(organization, session);
  const enabled = organization.modules.filter((key) =>
    organization.entitlements.includes(key),
  );
  return {
    db,
    organization,
    member,
    role,
    enabled,
    session,
    check(permission) {
      assert(role.permissions.includes(permission), "Permission denied", 403);
    },
    module(key) {
      assert(enabled.includes(key), "Module unavailable", 403);
    },
    log: (action, resourceId) =>
      db.create(Activity, { actorId: userId, action, resourceId }),
  };
}
