import { Router } from "express";
import { z } from "zod";
import { can, organizationBrands, P, hasBusinessAccess, requireBusinesses } from "../../../authorization.js";
import { assert } from "../../../errors.js";
import { IntakeLog, INTAKE_LOG_DAYS, LandingPage } from "../models.js";
import { clearContextCache } from "./api.js";
import { documentationModel, markdownOf, openApiOf, postmanOf } from "./docs.js";
import { healthOf, checklistOf } from "./health.js";
import { promptBody, promptPayload, savePrompt } from "./prompt.js";
import { runSelfTest } from "./testing.js";
import {
  activateExternal, contextOf, createBody, createExternalPage, externalOptions, externalPayload, issueSecret, pauseExternal, revokeSecret, updateBody, updateExternalPage,
} from "./service.js";

// Administration of external landing pages, mounted inside
// /api/landing-pages: the parent router already checked the view permission.
export const externalRoutes = Router();

const id = z.string().regex(/^[a-f\d]{24}$/i, "Invalid identifier.");
const manage = (req) => assert(can(req.user, P.landingPages.manage), "You can view landing pages but not edit them.", 403);
const publish = (req) => assert(can(req.user, P.landingPages.publish), "Activating a page requires the landing page publish permission.", 403);
async function load(req, { lean = false } = {}) {
  const query = LandingPage.findOne({ _id: id.parse(req.params.id), kind: "EXTERNAL" });
  const page = lean ? await query.lean() : await query;
  assert(page, "External landing page not found.", 404);
  requireBusinesses(req.user, [page.brandCode]);
  return page;
}
const answer = async (req, res, page, status = 200) => {
  clearContextCache();
  res.status(status).json(await externalPayload(page, req.user));
};

externalRoutes.get("/external/options", async (req, res) => {
  const brand = String(req.query.brand || "").toUpperCase();
  assert(organizationBrands(req.user).includes(brand) && hasBusinessAccess(req.user, brand), "Choose one of your brands.", 403);
  res.json(await externalOptions(brand, req.organization._id));
});
externalRoutes.post("/external", async (req, res) => {
  manage(req);
  const body = createBody.parse(req.body);
  requireBusinesses(req.user, [body.brandCode]);
  const page = await createExternalPage(body, req.actor);
  await answer(req, res, page, 201);
});

externalRoutes.get("/:id/external", async (req, res) => {
  res.json(await externalPayload(await load(req), req.user));
});
externalRoutes.patch("/:id/external", async (req, res) => {
  manage(req);
  const page = await load(req);
  await updateExternalPage(page, updateBody.parse(req.body), req.actor);
  await answer(req, res, page);
});

externalRoutes.post("/:id/external/secret", async (req, res) => {
  manage(req);
  const page = await load(req);
  const secret = await issueSecret(page, req.actor);
  clearContextCache();
  // Shown once. Only the encrypted value is stored.
  res.status(201).json({ secret, view: await externalPayload(page, req.user) });
});
externalRoutes.delete("/:id/external/secret", async (req, res) => {
  manage(req);
  const page = await load(req);
  await revokeSecret(page, req.actor);
  await answer(req, res, page);
});
externalRoutes.post("/:id/external/activate", async (req, res) => {
  publish(req);
  const page = await load(req);
  await activateExternal(page, req.actor);
  await answer(req, res, page);
});
externalRoutes.post("/:id/external/pause", async (req, res) => {
  publish(req);
  const page = await load(req);
  await pauseExternal(page, req.actor);
  await answer(req, res, page);
});

const FORMATS = {
  json: { of: (m) => m },
  markdown: { of: markdownOf, type: "text/markdown", ext: "md" },
  openapi: { of: openApiOf, type: "application/json", ext: "openapi.json" },
  postman: { of: postmanOf, type: "application/json", ext: "postman_collection.json" },
};
externalRoutes.get("/:id/external/docs", async (req, res) => {
  const page = await load(req, { lean: true });
  const format = z.enum(Object.keys(FORMATS)).default("json").parse(req.query.format);
  const { of, type, ext } = FORMATS[format];
  const result = of(await documentationModel(await contextOf(page)));
  if (!type) return res.json(result);
  res.set("Content-Disposition", `attachment; filename="erp-integration-${page._id}.${ext}"`);
  res.type(type).send(typeof result === "string" ? result : JSON.stringify(result, null, 2));
});

externalRoutes.get("/:id/external/prompt", async (req, res) => {
  res.json(await promptPayload(await contextOf(await load(req))));
});
externalRoutes.put("/:id/external/prompt", async (req, res) => {
  manage(req);
  const page = await load(req);
  assert(page.status !== "ARCHIVED", "Restore the page from the archive to edit it.", 409);
  await savePrompt(page, promptBody.parse(req.body), req.actor, contextOf);
  res.json(await promptPayload(await contextOf(page)));
});

externalRoutes.post("/:id/external/test", async (req, res) => {
  manage(req);
  const page = await load(req, { lean: true });
  const body = z.object({
    endpoint: z.string().max(40),
    params: z.record(z.string(), z.string().max(100)).optional(),
    query: z.record(z.string(), z.string().max(150)).optional(),
    body: z.record(z.string(), z.unknown()).optional(),
    type: z.enum(["ORDER", "PAID_ORDER", "LEAD"]).optional(),
  }).parse(req.body);
  res.json(await runSelfTest(page, body));
});
externalRoutes.get("/:id/external/health", async (req, res) => {
  const ctx = await contextOf(await load(req));
  const [health, checklist] = await Promise.all([healthOf(ctx), checklistOf(ctx)]);
  res.json({ health, checklist });
});
externalRoutes.get("/:id/external/logs", async (req, res) => {
  const page = await load(req, { lean: true });
  const q = z.object({ page: z.coerce.number().int().min(1).max(1000).default(1), kind: z.enum(["SELF_TEST", "CONNECTION", "PRODUCTION"]).optional() }).parse({ page: req.query.page || undefined, kind: req.query.kind || undefined });
  const filter = { landingPageId: page._id, ...(q.kind ? { kind: q.kind } : {}) };
  const limit = 25;
  const [items, total] = await Promise.all([
    IntakeLog.find(filter).select("-organizationId -landingPageId").sort({ at: -1 }).skip((q.page - 1) * limit).limit(limit).lean(),
    IntakeLog.countDocuments(filter),
  ]);
  res.json({ items, total, page: q.page, limit, retentionDays: INTAKE_LOG_DAYS });
});
