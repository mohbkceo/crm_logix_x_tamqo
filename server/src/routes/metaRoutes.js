import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { MetaWorkspace } from "../models/meta.js";
import { P, requirePermission, requireBusinesses } from "../authorization.js";
import { audit } from "../models/security.js";
import { assert } from "../errors.js";
import {
  encryptCredentials,
  decryptCredentials,
} from "../services/delivery/credentials.js";
import { metaRequest } from "../services/metaGraph.js";

const id = z.string().regex(/^[0-9a-f]{24}$/);
const assetId = z
  .string()
  .trim()
  .regex(/^\d{1,32}$/, "Enter a numeric Meta asset ID.");
const accountId = z
  .string()
  .trim()
  .transform((value) => value.replace(/^act_/, ""))
  .pipe(assetId);
const name = z.string().trim().min(1).max(100);
const revision = z.number().int().min(-1);
const profile = z.object({ name, accountId, pixelId: assetId });
const page = z
  .object({
    name,
    url: z
      .url()
      .max(2048)
      .transform((value) => {
        const url = new URL(value);
        assert(
          url.protocol === "https:" ||
            (url.protocol === "http:" &&
              ["localhost", "127.0.0.1"].includes(url.hostname)),
          "Enter an HTTPS page URL.",
        );
        assert(
          !url.username && !url.password && !url.search && !url.hash,
          "Use the page URL without credentials, query or fragment.",
        );
        return url.origin + (url.pathname.replace(/\/+$/, "") || "/");
      }),
    enabled: z.boolean(),
    profileId: id.nullable(),
    events: z
      .array(z.enum(["PageView", "InitiateCheckout", "Lead"]))
      .max(3)
      .transform((values) => [...new Set(values)]),
  })
  .refine(
    (data) => !data.enabled || (data.profileId && data.events.length),
    "Choose a tracking profile and at least one event to enable tracking.",
  );

export const metaRoutes = Router({ mergeParams: true });
metaRoutes.use(requirePermission(P.meta.manage), (req, res, next) => {
  requireBusinesses(req.user, [req.params.business]);
  res.set("Cache-Control", "no-store");
  next();
});

function view(doc) {
  return {
    profiles: doc?.profiles || [],
    pages: doc?.pages || [],
    revision: doc?.__v ?? -1,
    hasCredential: !!doc?.hasCredential,
  };
}
metaRoutes.get("/", async (req, res) =>
  res.json(view(await MetaWorkspace.findById(req.params.business))),
);

async function editable(req) {
  const doc =
    (await MetaWorkspace.findById(req.params.business)) ||
    new MetaWorkspace({ _id: req.params.business });
  assert(
    revision.parse(req.body.revision) === (doc.__v ?? -1),
    "Settings changed. Reload and try again.",
    409,
  );
  return doc;
}
async function save(req, res, doc, action, target) {
  await mongoose.connection.transaction(async (session) => {
    await doc.save({ session });
    await audit(
      req.actor,
      action,
      "MetaWorkspace",
      target || doc._id,
      doc._id,
      {},
      session,
    );
  });
  res.json(view(doc));
}
for (const [collection, schema] of [
  ["profiles", profile],
  ["pages", page],
]) {
  metaRoutes.put("/" + collection + "/:itemId", async (req, res) => {
    const doc = await editable(req);
    const data = schema.parse(req.body);
    const itemId = req.params.itemId;
    const item = itemId === "new" ? null : doc[collection].id(id.parse(itemId));
    assert(itemId === "new" || item, "Record not found.", 404);
    if (collection === "pages") {
      assert(
        !data.profileId || doc.profiles.id(data.profileId),
        "Choose a profile belonging to this business.",
      );
      assert(
        !doc.pages.some((p) => p.url === data.url && p.id !== itemId),
        "This landing page is already registered.",
        409,
      );
    }
    if (item) item.set(data);
    else doc[collection].push(data);
    await save(
      req,
      res,
      doc,
      collection === "pages" ? "META_PAGE_SAVED" : "META_PROFILE_SAVED",
      item?.id || doc[collection].at(-1).id,
    );
  });
  metaRoutes.delete("/" + collection + "/:itemId", async (req, res) => {
    const doc = await editable(req);
    const item = doc[collection].id(id.parse(req.params.itemId));
    assert(item, "Record not found.", 404);
    if (collection === "profiles")
      assert(
        !doc.pages.some((p) => p.profileId?.equals(item._id)),
        "Reassign or unlink the pages using this profile first.",
        409,
      );
    item.deleteOne();
    await save(
      req,
      res,
      doc,
      collection === "pages" ? "META_PAGE_REMOVED" : "META_PROFILE_REMOVED",
      req.params.itemId,
    );
  });
}

metaRoutes.put("/connection", async (req, res) => {
  const doc = await editable(req);
  const token = z
    .string()
    .trim()
    .min(1)
    .max(8192)
    .nullable()
    .parse(req.body.token);
  if (token) {
    await metaRequest(token, "me/adaccounts");
    doc.credential = encryptCredentials({ token });
  } else {
    doc.credential = undefined;
    // The encrypted field is excluded from the normal query.
    doc.markModified("credential");
  }
  doc.hasCredential = Boolean(token);
  await save(req, res, doc, token ? "META_TOKEN_SAVED" : "META_TOKEN_REMOVED");
});
async function tokenFor(business) {
  const connection =
    await MetaWorkspace.findById(business).select("+credential");
  assert(connection?.credential, "Connect a Meta access token first.", 409);
  return decryptCredentials(connection.credential).token;
}
metaRoutes.get("/accounts", async (req, res) => {
  res.json(
    await metaRequest(await tokenFor(req.params.business), "me/adaccounts", {
      after: z.string().max(4096).optional().parse(req.query.after),
    }),
  );
});
metaRoutes
  .route("/accounts/:accountId/pixels")
  .get(async (req, res) => {
    const edge = "act_" + accountId.parse(req.params.accountId) + "/adspixels";
    res.json(
      await metaRequest(await tokenFor(req.params.business), edge, {
        after: z.string().max(4096).optional().parse(req.query.after),
      }),
    );
  })
  .post(async (req, res) => {
    const account = accountId.parse(req.params.accountId);
    const pixel = await metaRequest(
      await tokenFor(req.params.business),
      "act_" + account + "/adspixels",
      { name: name.parse(req.body.name) },
    );
    await audit(
      req.actor,
      "META_PIXEL_CREATED",
      "MetaPixel",
      pixel.id,
      req.params.business,
      { accountId: account },
    );
    res.status(201).json(pixel);
  });

export async function publicMetaConfig(req, res) {
  res.set("Cache-Control", "no-store");
  const pageId = id.parse(req.params.id);
  const doc = await MetaWorkspace.findOne({ "pages._id": pageId });
  const landing = doc?.pages.id(pageId);
  const assigned = landing?.enabled && doc.profiles.id(landing.profileId);
  res.json(
    assigned
      ? { pixelId: assigned.pixelId, url: landing.url, events: landing.events }
      : { pixelId: null },
  );
}
