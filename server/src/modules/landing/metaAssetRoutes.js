import { Router } from "express";
import { z } from "zod";
import { P, can, hasBusinessAccess, organizationBrands, requireBusinesses } from "../../authorization.js";
import { assert } from "../../errors.js";
import { audit } from "../../models/security.js";
import { scopedKey } from "../../core/tenancy/context.js";
import { MetaWorkspace } from "../../models/meta.js";
import { encryptCredentials } from "../../services/delivery/credentials.js";
import { metaRequest } from "../../services/metaGraph.js";
import { LandingAdAssociation, MetaAssetGrant, MetaConnection } from "./models.js";
import { connectionToken } from "./metaAssets.js";

// Meta connections (Marketing API tokens) and explicit authorizations of ad
// accounts and datasets for brands. Owner and authorized brands are
// independent: an agency's ad account can serve Logix and Tamqo pages.
export const metaAssetRoutes = Router();
// A connection as returned to administrators: never its token.
const safe = (doc) => {
  const value = doc.toObject();
  delete value.credential;
  return value;
};

const id = z.string().regex(/^[a-f\d]{24}$/i);
const owner = {
  ownerType: z.enum(["ORGANIZATION", "BRAND", "EXTERNAL"]).default("ORGANIZATION"),
  ownerBrandCode: z.string().trim().toUpperCase().max(30).optional().nullable(),
  ownerName: z.string().trim().max(100).default(""),
};
metaAssetRoutes.use((req, res, next) => {
  assert(can(req.user, P.meta.manage), "Managing Meta assets requires the Meta management permission.", 403);
  res.set("Cache-Control", "no-store");
  next();
});
const brandsOf = (req) => organizationBrands(req.user).filter((b) => hasBusinessAccess(req.user, b));
function checkOwner(req, data) {
  if (data.ownerType === "BRAND") {
    assert(data.ownerBrandCode, "Choose the brand that owns this asset.");
    requireBusinesses(req.user, [data.ownerBrandCode]);
  } else data.ownerBrandCode = undefined;
  if (data.ownerType === "EXTERNAL") assert(data.ownerName, "Name the external owner (for example the agency).");
}

// ---- Connections ----
metaAssetRoutes.get("/connections", async (_req, res) => {
  res.json(await MetaConnection.find().sort({ name: 1 }).lean());
});
const connectionBody = z.object({ name: z.string().trim().min(1).max(100), token: z.string().trim().min(20).max(8192).optional(), ...owner });
metaAssetRoutes.post("/connections", async (req, res) => {
  const body = connectionBody.parse(req.body);
  checkOwner(req, body);
  assert(body.token, "Paste a Marketing API access token.");
  // Verified before storage (read-only call).
  await metaRequest(body.token, "me/adaccounts");
  const doc = await MetaConnection.create({
    ...body,
    token: undefined,
    credential: encryptCredentials({ token: body.token }),
    hasToken: true,
    health: { status: "OK", checkedAt: new Date() },
    createdBy: req.actor,
  });
  await audit(req.actor, "META_CONNECTION_CREATED", "MetaConnection", doc._id, body.ownerBrandCode, { ownerType: body.ownerType });
  res.status(201).json(safe(doc));
});
// Re-uses the Marketing token already saved for a brand in Meta Tracking
// (copied server-side, never shown).
metaAssetRoutes.post("/connections/import", async (req, res) => {
  const { brandCode } = z.object({ brandCode: z.string().trim().toUpperCase().min(2).max(30) }).parse(req.body);
  requireBusinesses(req.user, [brandCode]);
  const workspace = await MetaWorkspace.findById(scopedKey(brandCode)).select("+credential").lean();
  assert(workspace?.credential, "This brand has no Marketing API token in Meta Tracking.", 409);
  const doc = await MetaConnection.create({
    name: `${brandCode} (Meta Tracking token)`,
    ownerType: "BRAND",
    ownerBrandCode: brandCode,
    credential: workspace.credential,
    hasToken: true,
    health: { status: "UNVERIFIED" },
    createdBy: req.actor,
  });
  await audit(req.actor, "META_CONNECTION_IMPORTED", "MetaConnection", doc._id, brandCode, {});
  res.status(201).json(safe(doc));
});
metaAssetRoutes.patch("/connections/:connectionId", async (req, res) => {
  const doc = await MetaConnection.findById(id.parse(req.params.connectionId)).select("+credential");
  assert(doc, "Connection not found.", 404);
  const body = connectionBody.partial().parse(req.body);
  const merged = { ownerType: body.ownerType ?? doc.ownerType, ownerBrandCode: body.ownerBrandCode ?? doc.ownerBrandCode, ownerName: body.ownerName ?? doc.ownerName };
  checkOwner(req, merged);
  if (body.token) {
    await metaRequest(body.token, "me/adaccounts");
    doc.credential = encryptCredentials({ token: body.token });
    doc.hasToken = true;
    doc.health = { status: "OK", checkedAt: new Date() };
  }
  doc.set({ ...(body.name ? { name: body.name } : {}), ...merged });
  await doc.save();
  await audit(req.actor, "META_CONNECTION_UPDATED", "MetaConnection", doc._id, doc.ownerBrandCode, { tokenChanged: Boolean(body.token) });
  res.json(safe(doc));
});
metaAssetRoutes.post("/connections/:connectionId/test", async (req, res) => {
  const connectionId = id.parse(req.params.connectionId);
  let health;
  try {
    await metaRequest(await connectionToken(connectionId), "me/adaccounts");
    health = { status: "OK", checkedAt: new Date(), error: "" };
  } catch (error) {
    health = { status: "ERROR", checkedAt: new Date(), error: String(error.message).slice(0, 300) };
  }
  await MetaConnection.updateOne({ _id: connectionId }, { $set: { health } });
  res.json(health);
});
metaAssetRoutes.delete("/connections/:connectionId", async (req, res) => {
  const connectionId = id.parse(req.params.connectionId);
  const grants = await MetaAssetGrant.find({ connectionId, active: true }).select("_id").lean();
  assert(
    !(await LandingAdAssociation.exists({ grantId: { $in: grants.map((g) => g._id) }, active: true })),
    "Pages are associated with ad sets of this connection. End those associations first.",
    409,
  );
  await MetaAssetGrant.updateMany({ connectionId }, { $set: { active: false } });
  await MetaConnection.deleteOne({ _id: connectionId });
  await audit(req.actor, "META_CONNECTION_REMOVED", "MetaConnection", connectionId, undefined, {});
  res.status(204).end();
});
// Ad accounts the connection's token can read (to grant them).
metaAssetRoutes.get("/connections/:connectionId/ad-accounts", async (req, res) => {
  res.json(await metaRequest(await connectionToken(id.parse(req.params.connectionId)), "me/adaccounts", { after: z.string().max(4096).optional().parse(req.query.after) }));
});

// ---- Grants ----
metaAssetRoutes.get("/grants", async (req, res) => {
  const grants = await MetaAssetGrant.find().sort({ kind: 1, name: 1 }).lean();
  const workspaces = await MetaWorkspace.find({ _id: { $in: brandsOf(req).map((b) => scopedKey(b)) } }).select("brandCode profiles._id profiles.name profiles.pixelId").lean();
  res.json({
    grants,
    datasets: workspaces.flatMap((w) => (w.profiles || []).map((p) => ({ workspaceId: w._id, brandCode: w.brandCode || w._id, profileId: p._id, name: p.name, pixelId: p.pixelId }))),
    brands: brandsOf(req),
  });
});
const grantBody = z.object({
  kind: z.enum(["AD_ACCOUNT", "DATASET"]),
  assetId: z.string().trim().transform((v) => v.replace(/^act_/, "")).pipe(z.string().regex(/^\d{1,32}$/)).optional(),
  name: z.string().trim().max(150).default(""),
  connectionId: id.optional(),
  profileId: id.optional(),
  workspaceId: z.string().max(80).optional(),
  authorizedBrandCodes: z.array(z.string().trim().toUpperCase().max(30)).max(30).default([]),
  ...owner,
});
metaAssetRoutes.post("/grants", async (req, res) => {
  const body = grantBody.parse(req.body);
  // Authorizing a brand requires access to that brand.
  if (body.authorizedBrandCodes.length) requireBusinesses(req.user, body.authorizedBrandCodes);
  let data;
  if (body.kind === "AD_ACCOUNT") {
    assert(body.connectionId && body.assetId, "Choose a connection and an ad account.");
    checkOwner(req, body);
    const connection = await MetaConnection.findById(body.connectionId).lean();
    assert(connection, "Connection not found.", 404);
    // The connection's token must actually reach this ad account.
    const accounts = [];
    let after;
    do {
      const page = await metaRequest(await connectionToken(connection._id), "me/adaccounts", { after });
      accounts.push(...page.items);
      after = page.after;
    } while (after && accounts.length < 1000);
    const account = accounts.find((a) => String(a.id).replace(/^act_/, "") === body.assetId);
    assert(account, "This connection's token has no access to that ad account in Meta.", 403);
    data = { kind: "AD_ACCOUNT", assetId: body.assetId, name: body.name || account.name, connectionId: connection._id, ownerType: body.ownerType, ownerBrandCode: body.ownerBrandCode, ownerName: body.ownerName };
  } else {
    assert(body.workspaceId && body.profileId, "Choose the dataset to share.");
    const workspace = await MetaWorkspace.findById(body.workspaceId).lean();
    const ownerBrand = workspace?.brandCode || workspace?._id;
    assert(workspace && workspace._id === scopedKey(ownerBrand), "Dataset not found.", 404);
    requireBusinesses(req.user, [ownerBrand]);
    const profile = workspace.profiles.find((p) => String(p._id) === body.profileId);
    assert(profile && /^\d+$/.test(profile.pixelId || ""), "Dataset not found.", 404);
    data = { kind: "DATASET", assetId: profile.pixelId, name: body.name || profile.name, workspaceId: workspace._id, profileId: profile._id, ownerType: "BRAND", ownerBrandCode: ownerBrand };
  }
  const brandsAllowed = new Set(organizationBrands(req.user));
  assert(body.authorizedBrandCodes.every((b) => brandsAllowed.has(b)), "Authorize only brands of this organization.");
  const doc = await MetaAssetGrant.findOneAndUpdate(
    { kind: data.kind, assetId: data.assetId, profileId: data.profileId ?? null },
    { $set: { ...data, active: true, authorizedBrandCodes: [...new Set(body.authorizedBrandCodes)] }, $setOnInsert: { createdBy: req.actor } },
    { upsert: true, new: true },
  );
  await audit(req.actor, "META_ASSET_AUTHORIZED", "MetaAssetGrant", doc._id, data.ownerBrandCode, { kind: data.kind, assetId: data.assetId, brands: doc.authorizedBrandCodes });
  res.status(201).json(doc);
});
metaAssetRoutes.patch("/grants/:grantId", async (req, res) => {
  const doc = await MetaAssetGrant.findById(id.parse(req.params.grantId));
  assert(doc, "Authorization not found.", 404);
  const body = z.object({ authorizedBrandCodes: z.array(z.string().trim().toUpperCase().max(30)).max(30).optional(), active: z.boolean().optional(), name: z.string().trim().max(150).optional() }).parse(req.body);
  // Changing who may use an asset requires access to every brand involved.
  const involved = [...new Set([...(doc.authorizedBrandCodes || []), ...(body.authorizedBrandCodes || [])])];
  if (involved.length) requireBusinesses(req.user, involved);
  if (body.authorizedBrandCodes) {
    const removed = doc.authorizedBrandCodes.filter((b) => !body.authorizedBrandCodes.includes(b) && b !== doc.ownerBrandCode);
    if (doc.kind === "AD_ACCOUNT" && removed.length)
      assert(
        !(await LandingAdAssociation.exists({ grantId: doc._id, brandCode: { $in: removed }, active: true })),
        `Pages of ${removed.join(", ")} are associated with this ad account. End those associations first.`,
        409,
      );
    doc.authorizedBrandCodes = [...new Set(body.authorizedBrandCodes)];
  }
  if (body.active !== undefined) doc.active = body.active;
  if (body.name !== undefined) doc.name = body.name;
  await doc.save();
  await audit(req.actor, "META_ASSET_AUTHORIZATION_CHANGED", "MetaAssetGrant", doc._id, doc.ownerBrandCode, { brands: doc.authorizedBrandCodes, active: doc.active });
  res.json(doc);
});
