import { admin, isAdmin } from "./admin.js";
import { financeRoutes } from "./finance.js";
import { channelRoutes, intake } from "./channels.js";
import { catalogRoutes, Workflow } from "./catalog.js";
import { orderRoutes } from "./orders.js";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import bcrypt from "bcryptjs";
import { createHash, randomBytes } from "node:crypto";
import mongoose from "mongoose";
import { z } from "zod";
import { config } from "../config.js";
import { assert } from "../errors.js";
import { identityInput } from "../auth.js";
import {
  Account,
  Login,
  Organization,
  Member,
  Invitation,
  Role,
  Brand,
  Team,
  Location,
  Activity,
  store,
  context,
} from "./store.js";
import {
  templates,
  modules,
  roles,
  permissions,
  recommendedStages,
  types,
} from "../../../shared/platform.js";

const router = Router();
const cookie = "platform_session";
const options = {
  httpOnly: true,
  secure: config.production,
  sameSite: "strict",
  path: "/api/platform",
};
const digest = (value) => createHash("sha256").update(value).digest("hex");
const token = () => randomBytes(32).toString("hex");
const limit = rateLimit({ windowMs: 900000, limit: 30 });
const name = z.string().trim().min(1).max(120);
const email = identityInput.shape.email;
const id = z.string().regex(/^[a-f0-9]{24}$/);
const selection = z
  .array(z.enum(modules))
  .max(modules.length)
  .transform((items) => [...new Set(items)]);
const tx = (fn) => mongoose.connection.transaction(fn);
router.post(["/register", "/login"], limit, async (req, res) => {
  const signup = req.path === "/register";
  const data = (
    signup
      ? identityInput.pick({ email: true, name: true, password: true })
      : identityInput.pick({ email: true, password: true })
  )
    .strict()
    .parse(req.body);
  assert(Buffer.byteLength(data.password) <= 72, "Password exceeds 72 bytes");
  const account = signup
    ? await Account.create({
        name: data.name,
        email: data.email,
        passwordHash: await bcrypt.hash(data.password, 12),
      })
    : await Account.findOne({
        email: data.email,
        disabled: { $ne: true },
      }).select("+passwordHash");
  assert(
    account &&
      (signup || (await bcrypt.compare(data.password, account.passwordHash))),
    "Invalid credentials",
    401,
  );
  const key = token(),
    maxAge = 8 * 3600000;
  await Login.create({
    userId: account._id,
    tokenHash: digest(key),
    expiresAt: new Date(Date.now() + maxAge),
    ip: req.ip,
  });
  res
    .cookie(cookie, key, { ...options, maxAge })
    .status(204)
    .end();
});
router.post("/intake", intake);
router.use(async (req, res, next) => {
  const key = req.cookies[cookie];
  res.set("Cache-Control", "private, no-store");
  const login =
    key &&
    (await Login.findOne({
      tokenHash: digest(key),
      expiresAt: { $gt: new Date() },
      revokedAt: null,
    }));
  req.account =
    login &&
    (await Account.findOne({ _id: login.userId, disabled: { $ne: true } }));
  assert(req.account, "Sign in required", 401);
  req.login = login;
  next();
});
router.post("/logout", async (req, res) => {
  await Login.updateOne({ _id: req.login._id }, { revokedAt: new Date() });
  res.clearCookie(cookie, options).status(204).end();
});
router.use("/admin", admin);
router.get("/me", async (req, res) => {
  const ids = await Member.distinct("organizationId", {
    userId: req.account._id,
    disabled: { $ne: true },
  });
  res.json({
    isAdmin: isAdmin(req.account),
    name: req.account.name,
    organizations: await Organization.find({
      _id: { $in: ids },
      legacy: { $ne: true },
      status: "active",
    }).select("name"),
  });
});
router.post("/organizations", async (req, res) => {
  const data = z
    .object({
      name,
      template: z.enum(Object.keys(templates)),
      modules: selection.optional(),
      currency: z.string().regex(/^[A-Z]{3}$/),
    })
    .strict()
    .parse(req.body);
  res.status(201).json(
    await tx(async (session) => {
      const [org] = await Organization.create(
        [{ ...data, modules: data.modules ?? templates[data.template] }],
        { session },
      );
      const db = store(org._id, session);
      await db.create(Member, {
        userId: req.account._id,
        name: req.account.name,
        role: "Owner",
      });
      await db.create(Brand, { name: org.name });
      const steps = recommendedStages[data.template];
      const stages = steps.map((milestone, i) => ({
        name: milestone,
        milestone,
        next: steps.slice(i + 1, i + 2),
        required: [],
        roles: [],
      }));
      await db.create(Workflow, {
        name: data.template,
        version: 1,
        stages,
        types: data.template === "Subscriptions" ? ["subscription"] : types,
      });
      await db.create(Activity, {
        actorId: req.account._id,
        action: "organization.created",
        resourceId: org._id,
      });
      return org;
    }),
  );
});
router.post("/accept", async (req, res) => {
  const key = z.string().length(64).parse(req.body.token);
  res.json(
    await tx(async (session) => {
      const invitation = await Invitation.findOneAndUpdate(
        {
          digest: digest(key),
          email: req.account.email,
          expiresAt: { $gt: new Date() },
          acceptedAt: null,
        },
        { acceptedAt: new Date() },
        { session },
      );
      assert(invitation, "Invitation unavailable", 403);
      const org = await Organization.findOne({
        _id: invitation.organizationId,
        status: "active",
        legacy: { $ne: true },
      }).session(session);
      assert(org, "Workspace unavailable", 403);
      const db = store(org._id, session);
      const member = await db.create(Member, {
        userId: req.account._id,
        name: req.account.name,
        role: invitation.role,
        teamId: invitation.teamId,
      });
      await db.create(Activity, {
        actorId: req.account._id,
        action: "member.joined",
        resourceId: member._id,
      });
      return member;
    }),
  );
});
const workspace = Router({ mergeParams: true });
router.use("/organizations/:org", workspace);
function route(method, path, permission, handler) {
  workspace[method](path, async (req, res) => {
    const run = async (session) => {
      const ctx = await context(
        req.account._id,
        id.parse(req.params.org),
        session,
      );
      if (permission) ctx.check(permission);
      return handler(ctx, req.body, req.params);
    };
    res.json(await (method === "get" ? run(null) : tx(run)));
  });
}
route("get", "/", null, ({ organization, member, enabled, role }) => ({
  organization,
  member,
  enabled,
  permissions: role.permissions,
  orderScope: role.scope,
}));
for (const [path, Model, permission] of [
  ["brands", Brand, null],
  ["locations", Location, "settings"],
  ["teams", Team, "members"],
]) {
  route("get", "/" + path, permission, ({ db }) => db.list(Model));
  route(
    "post",
    "/" + path,
    permission || "settings",
    async ({ db, log }, body) => {
      const doc = await db.create(
        Model,
        z.object({ name }).strict().parse(body),
      );
      await log(path + ".created", doc._id);
      return doc;
    },
  );
}
route("get", "/members", "members", ({ db }) => db.list(Member));
route(
  "patch",
  "/members/:member",
  "members",
  async ({ member, db, log }, body, params) => {
    assert(member.role === "Owner", "Owner required", 403);
    const input = z
      .object({
        role: name,
        disabled: z.boolean(),
        teamId: id.nullable().optional(),
      })
      .strict()
      .parse(body);
    const target = await db.get(Member, id.parse(params.member));
    assert(
      target.role !== "Owner" && input.role !== "Owner",
      "Owner protected",
      403,
    );
    assert(
      Object.hasOwn(roles, input.role) ||
        (await db.one(Role, { name: input.role })),
      "Unknown role",
    );
    if (input.teamId) await db.get(Team, input.teamId);
    target.set(input);
    await target.save();
    await log("member.changed", target._id);
    return target;
  },
);
route("get", "/activity", "audit", ({ db }) => db.list(Activity).limit(100));
route("get", "/roles", "members", ({ db }) => db.list(Role));
route("post", "/roles", "members", async ({ db, log, member }, body) => {
  assert(member.role === "Owner", "Owner required", 403);
  const data = z
    .object({
      name,
      permissions: z.array(z.enum(permissions)),
      scope: z.enum(["own", "assigned", "team", "brand", "organization"]),
      brandIds: z.array(id).max(100).default([]),
    })
    .strict()
    .parse(body);
  assert(!Object.hasOwn(roles, data.name), "Reserved role");
  assert(
    (data.scope === "brand") === !!data.brandIds.length,
    "Choose brands for brand-scoped orders",
  );
  for (const brand of data.brandIds) await db.get(Brand, brand);
  const role = await db.create(Role, data);
  await log("role.created", role._id);
  return role;
});
route("post", "/invite", "members", async ({ db, member, log }, body) => {
  const data = z
    .object({ email, role: name, teamId: id.optional() })
    .strict()
    .parse(body);
  assert(
    ["Owner", "Administrator"].includes(member.role) && data.role !== "Owner",
    "Cannot grant role",
    403,
  );
  assert(
    Object.hasOwn(roles, data.role) ||
      (await db.one(Role, { name: data.role })),
    "Unknown role",
  );
  if (data.teamId) await db.get(Team, data.teamId);
  const key = token();
  const invite = await db.create(Invitation, {
    ...data,
    digest: digest(key),
    expiresAt: new Date(Date.now() + 86400000),
  });
  await log("member.invited", invite._id);
  return { token: key };
});
catalogRoutes(route);
orderRoutes(route);
channelRoutes(route);
financeRoutes(route);
export default router;
