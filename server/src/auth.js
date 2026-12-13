import { Router } from "express";
import { scopedKey } from "./core/tenancy/context.js";
import bcrypt from "bcryptjs";
import { createHash, randomBytes } from "node:crypto";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { config } from "./config.js";
import { assert } from "./errors.js";
import {
  User,
  Session,
  RegistrationSetting,
  audit,
} from "./models/security.js";
import { requirePermission, P } from "./authorization.js";
import { OPERATIONAL_ROLES } from '../../shared/tracking.js';
import { TrackingSetting } from './models/tracking.js';
import { validateWhatsApp } from './services/profileService.js';
import { transaction } from './services/orderService.js';
import { Membership, Brand } from './core/tenancy/models.js';
import { runUnscoped } from './core/tenancy/context.js';
import { LEGACY_ORGANIZATION_ID } from './core/tenancy/legacy.js';
import { resolveOrganization, effectiveUser, organizationSummary } from './core/tenancy/membership.js';
import { PlatformSetting } from './platform/models.js';
const router = Router(),
  cookie = "workspace_session";
const options = {
  httpOnly: true,
  sameSite: "strict",
  secure: config.production,
  path: "/",
  maxAge: 8 * 3600000,
};
const hash = (token) => createHash("sha256").update(token).digest("hex");
export const identityInput = z.object({
  name: z.string().trim().min(2).max(150),
  email: z
    .string()
    .trim()
    .email()
    .transform((s) => s.toLowerCase()),
  password: z.string().min(12).max(72),
  whatsappPhone: z.string().max(40).optional(),
  requestedOperationalRole: z.enum(OPERATIONAL_ROLES).optional(),
});
export async function authenticated(req) {
  const token = req.cookies[cookie];
  if (typeof token !== "string" || token.length !== 64) return null;
  const session = await Session.findOne({
    tokenHash: hash(token),
    revokedAt: null,
    expiresAt: { $gt: new Date() },
  });
  if (!session) return null;
  const user = await User.findOne({ _id: session.userId, status: "ACTIVE" }).select('+whatsappPhone');
  if (!user) return null;
  req.session = session;
  await Session.updateOne(
    { _id: session._id },
    { $set: { lastSeenAt: new Date() } },
  );
  return user;
}
export async function requireAuth(req, _res, next) {
  req.user = await authenticated(req);
  assert(req.user, "Please sign in.", 401, "UNAUTHENTICATED");
  req.actor = { userId: req.user._id, name: req.user.name };
  next();
}
async function signIn(user, req, res) {
  const token = randomBytes(32).toString("hex");
  const session = await Session.create({
    userId: user._id,
    tokenHash: hash(token),
    ip: req.ip,
    userAgent: String(req.headers["user-agent"] || "").slice(0, 500),
    lastSeenAt: new Date(),
    expiresAt: new Date(Date.now() + options.maxAge),
  });
  await User.updateOne(
    { _id: user._id },
    { $set: { lastLoginAt: new Date() } },
  );
  res
    .cookie(cookie, token, options)
    .json(await sessionPayload({ session }, await User.findById(user._id).select('+whatsappPhone')));
}
// The signed-in account inside its selected organization. `user` is the
// effective member (organization grants applied) so existing clients keep
// working; `organizations` lists every workspace the account can open.
export async function sessionPayload(req, account) {
  if (!account) return { user: null };
  const resolved = await resolveOrganization(account, { session: req.session });
  const organizations = resolved.memberships
    .filter((m) => m.organization.status === "ACTIVE")
    .map((m) => organizationSummary(m.organization));
  const platformAdmin = account.platformRole === "PLATFORM_ADMIN";
  if (!resolved.organization)
    return { user: account, organization: null, organizations, platformAdmin, onboardingRequired: !resolved.suspended };
  const brands = await runUnscoped(() =>
    Brand.find({ organizationId: resolved.organization._id }).sort({ sortOrder: 1, name: 1 }).select("code name color active").lean(),
  );
  return {
    user: await effectiveUser(account, resolved.membership, resolved.organization),
    organization: { ...organizationSummary(resolved.organization), brands },
    support: Boolean(resolved.membership.support),
    organizations,
    platformAdmin,
  };
}
router.get("/session", async (req, res) =>
  res.json(await sessionPayload(req, await authenticated(req))),
);
router.get("/me", requireAuth, async (req, res) => res.json(await sessionPayload(req, req.user)));
router.get('/profile-policy', async (_req, res) => {
  const settings = await TrackingSetting.findById(scopedKey("tracking")) || new TrackingSetting({ _id: scopedKey("tracking") });
  res.json({ requireWhatsApp: settings.requireWhatsApp, operationalRoles: settings.operationalRoles.filter(r => r.enabled) });
});
router.patch('/profile', requireAuth, async (req, res) => {
  const data = z.object({ whatsappPhone: z.string().max(40), expectedRevision: z.number().int().min(0) }).strict().parse(req.body);
  const phone = await validateWhatsApp(data.whatsappPhone);
  const user = await transaction(async session => {
    const updated = await User.findOneAndUpdate({ _id: req.user._id, __v: data.expectedRevision }, { $set: { whatsappPhone: phone }, $inc: { __v: 1 } }, { new: true, session }).select('+whatsappPhone');
    assert(updated, 'Profile changed. Reload and try again.', 409);
    await audit(req.actor, 'USER_PROFILE_COMPLETED', 'User', updated._id, undefined, {}, session);
    return updated;
  });
  res.json({ user });
});
const limit = rateLimit({
  windowMs: 15 * 60000,
  limit: process.env.NODE_ENV === "test" ? 100 : 20,
  standardHeaders: true,
  legacyHeaders: false,
});
router.post("/login", limit, async (req, res) => {
  const email = String(req.body.email || "")
    .trim()
    .toLowerCase();
  const user = await User.findOne({ email, status: "ACTIVE" }).select(
    "+passwordHash",
  );
  assert(
    user &&
      typeof req.body.password === "string" &&
      req.body.password.length <= 72 &&
      (await bcrypt.compare(req.body.password, user.passwordHash)),
    "Invalid email or password.",
    401,
  );
  await signIn(user, req, res);
});
router.post("/register", limit, async (req, res) => {
  const data = identityInput.parse(req.body);
  const settings = await RegistrationSetting.findById("registration").select(
    "+registrationKeyHash",
  );
  const key = req.body.registrationKey;
  assert(
    settings?.registrationEnabled &&
      settings.registrationKeyHash &&
      (!settings.registrationKeyExpiresAt ||
        settings.registrationKeyExpiresAt > new Date()) &&
      typeof key === "string" &&
      key.length <= 72 &&
      (await bcrypt.compare(key, settings.registrationKeyHash)),
    "Registration is unavailable or the registration key is invalid.",
    403,
  );
  const user = await User.create({
    name: data.name,
    email: data.email,
    passwordHash: await bcrypt.hash(data.password, 12),
    role: "EMPLOYEE",
    businessAccess: [],
    permissions: [],
    operationalRoles: [],
    requestedOperationalRole: data.requestedOperationalRole,
    whatsappPhone: await validateWhatsApp(data.whatsappPhone),
  });
  // The registration key belongs to the legacy workspace: its employees
  // join it with their (initially empty) User grants.
  await Membership.updateOne(
    { userId: user._id, organizationId: LEGACY_ORGANIZATION_ID },
    { $setOnInsert: { status: "ACTIVE", inheritUserGrants: true, allBrands: true, joinedAt: new Date() } },
    { upsert: true },
  );
  await audit(
    { userId: user._id, name: user.name },
    "USER_CREATED",
    "User",
    user._id,
  );
  await signIn(user, req, res);
});
// Self-service sign-up of a new company. Closed unless the platform owner
// enables it; the account joins no organization until it creates one.
router.post("/signup", limit, async (req, res) => {
  const settings = await PlatformSetting.findById("platform").lean();
  assert(settings?.publicSignupEnabled, "Sign-up is not available.", 403, "SIGNUP_DISABLED");
  const data = identityInput.parse(req.body);
  assert(!(await User.exists({ email: data.email })), "An account with this email already exists. Sign in instead.", 409, "CONFLICT");
  const user = await User.create({
    name: data.name,
    email: data.email,
    passwordHash: await bcrypt.hash(data.password, 12),
    role: "EMPLOYEE",
    businessAccess: [],
    permissions: [],
    operationalRoles: [],
    signupSource: "PLATFORM",
  });
  await signIn(user, req, res);
});
router.post("/logout", requireAuth, async (req, res) => {
  await Session.updateOne(
    { _id: req.session._id },
    { $set: { revokedAt: new Date() } },
  );
  await audit(req.actor, "SESSION_REVOKED", "Session", req.session._id);
  res
    .clearCookie(cookie, { ...options, maxAge: undefined })
    .status(204)
    .end();
});
router.get(
  "/sessions",
  requireAuth,
  requirePermission(P.sessions.viewOwn),
  async (req, res) =>
    res.json(
      await Session.find({
        userId: req.user._id,
        revokedAt: null,
        expiresAt: { $gt: new Date() },
      })
        .select("-tokenHash")
        .lean(),
    ),
);
router.delete(
  "/sessions/:id",
  requireAuth,
  requirePermission(P.sessions.revokeOwn),
  async (req, res) => {
    const s = await Session.findOneAndUpdate(
      { _id: req.params.id, userId: req.user._id },
      { revokedAt: new Date() },
    );
    assert(s, "Session not found", 404);
    await audit(req.actor, "SESSION_REVOKED", "Session", s._id);
    res.status(204).end();
  },
);
export default router;
