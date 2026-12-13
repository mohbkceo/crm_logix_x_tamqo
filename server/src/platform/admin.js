import mongoose from "mongoose";
import { z } from "zod";
import { Router } from "express";
import { Organization, Account, Member } from "./store.js";
import { Job } from "./automations.js";
import { assert } from "../errors.js";
import { id, name } from "./catalog.js";
import { modules } from "../../../shared/platform.js";
const AdminEvent = mongoose.model(
  "PlatformAudit",
  new mongoose.Schema(
    {
      actorId: mongoose.Schema.Types.ObjectId,
      action: String,
      organizationId: mongoose.Schema.Types.ObjectId,
      changes: Object,
    },
    { timestamps: true },
  ),
);
export const isAdmin = (account) =>
  (process.env.PLATFORM_ADMIN_IDS || "")
    .split(",")
    .includes(String(account._id));
export const admin = Router();
admin.use((req, res, next) => {
  assert(isAdmin(req.account), "Platform administrator required", 403);
  next();
});
admin.get("/", async (req, res) => {
  await AdminEvent.create({
    actorId: req.account._id,
    action: "overview.read",
  });
  const organizations = await Organization.find({
    legacy: { $ne: true },
  }).select("name status plan entitlements modules");
  const usage = await Member.aggregate([
    { $group: { _id: "$organizationId", members: { $sum: 1 } } },
  ]);
  const jobs = await Job.aggregate([
    { $group: { _id: "$status", count: { $sum: 1 } } },
  ]);
  res.json({
    organizations,
    usage,
    jobs,
    accounts: await Account.find().select("name disabled createdAt"),
    health: mongoose.connection.readyState === 1 ? "online" : "offline",
    audit: await AdminEvent.find().sort({ _id: -1 }).limit(50),
  });
});
admin.patch("/:org", async (req, res) => {
  const changes = z
    .object({
      status: z.enum(["active", "suspended"]),
      plan: name,
      entitlements: z.array(z.enum(modules)),
    })
    .strict()
    .parse(req.body);
  await mongoose.connection.transaction(async (session) => {
    const org = await Organization.findOne({
      _id: id.parse(req.params.org),
      legacy: { $ne: true },
    }).session(session);
    assert(org, "Not found", 404);
    assert(
      org.modules.every((m) => changes.entitlements.includes(m)),
      "Disable active modules in the workspace first",
      409,
    );
    assert(
      changes.status === "active" ||
        !(await Job.exists({
          organizationId: org._id,
          status: { $nin: ["sent", "failed"] },
        }).session(session)),
      "Resolve pending jobs",
      409,
    );
    org.set(changes);
    await org.save();
    await AdminEvent.create(
      [
        {
          actorId: req.account._id,
          organizationId: org._id,
          action: "organization.changed",
          changes,
        },
      ],
      { session },
    );
  });
  res.status(204).end();
});
