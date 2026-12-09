import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import request from "supertest";
import { app } from "../src/app.js";
import { User } from "../src/models/security.js";
import { MetaWorkspace } from "../src/models/meta.js";

const base = "/api/settings/meta/LOGIX";
let db, manager, staff;
before(async () => {
  process.env.DELIVERY_CREDENTIALS_ENCRYPTION_KEY =
    randomBytes(32).toString("hex");
  db = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(db.getUri());
  async function login(name, permissions) {
    const email = name + "@example.test";
    const password = "meta-test-password";
    await User.create({
      name,
      email,
      permissions,
      businessAccess: ["LOGIX"],
      passwordHash: await bcrypt.hash(password, 4),
    });
    const agent = request.agent(app);
    await agent.post("/api/auth/login").send({ email, password }).expect(200);
    return agent;
  }
  manager = await login("manager", ["meta.manage"]);
  staff = await login("employee", ["settings.view"]);
});
after(async () => {
  await mongoose.disconnect();
  await db?.stop();
});

test("Meta management requires designated permissions and business access", async () => {
  await request(app).get(base).expect(401);
  await staff.get(base).expect(403);
  await staff
    .put(base + "/profiles/new")
    .send({})
    .expect(403);
  await manager.get("/api/settings/meta/TAMQO").expect(403);
});

test("Page assignments are live, scoped, revision checked, and independently pausable", async () => {
  let { body: state } = await manager.get(base).expect(200);
  async function put(path, body, status = 200) {
    const result = await manager
      .put(base + path)
      .send({ revision: state.revision, ...body })
      .expect(status);
    if (status === 200) state = result.body;
  }
  await put("/profiles/new", {
    name: "Campaign A",
    accountId: "act_123",
    pixelId: "12345",
  });
  await put("/profiles/new", {
    name: "Campaign B",
    accountId: "456",
    pixelId: "67890",
  });
  const profile = state.profiles[0];
  const page = {
    name: "NFC",
    url: "https://example.test/nfc/",
    enabled: true,
    events: ["PageView", "Lead"],
    profileId: profile._id,
  };
  await put(
    "/pages/new",
    { ...page, profileId: new mongoose.Types.ObjectId().toString() },
    400,
  );
  await put("/pages/new", { ...page, events: ["Purchase"] }, 400);
  await put("/pages/new", page);
  await put("/pages/new", page, 409);
  const path = "/pages/" + state.pages[0]._id;
  const config = "/api/public/meta/" + state.pages[0]._id;
  const initial = await request(app).get(config).expect(200);
  await manager
    .delete(base + "/profiles/" + profile._id)
    .send({ revision: state.revision })
    .expect(409);
  assert.deepEqual(initial.body, {
    pixelId: "12345",
    url: "https://example.test/nfc",
    events: ["PageView", "Lead"],
  });
  const stale = state.revision;
  await put(path, { ...page, profileId: state.profiles[1]._id });
  await put(path, { ...page, revision: stale }, 409);
  assert.equal((await request(app).get(config)).body.pixelId, "67890");
  await put(path, { ...page, enabled: false, profileId: null });
  assert.deepEqual((await request(app).get(config)).body, { pixelId: null });
  const removed = await manager
    .delete(base + path)
    .send({ revision: state.revision })
    .expect(200);
  assert.equal(removed.body.pages.length, 0);
  await manager
    .delete(base + "/profiles/" + profile._id)
    .send({ revision: removed.body.revision })
    .expect(200);
});

test("Token verification, asset discovery, explicit pixel creation and credential removal", async (t) => {
  const token = "dummy-meta-token";
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.headers.Authorization, "Bearer " + token);
    assert.equal(url.hostname, "graph.facebook.com");
    calls.push([
      url.pathname,
      options.method || "GET",
      url.searchParams.get("after"),
    ]);
    return Response.json(
      options.method === "POST"
        ? { id: "9123" }
        : {
            data: [{ id: "1234", name: "Sandbox" }],
            paging: { next: "redacted", cursors: { after: "next" } },
          },
    );
  });
  const state = (await manager.get(base)).body;
  const saved = (
    await manager
      .put(base + "/connection")
      .send({ token, revision: state.revision })
      .expect(200)
  ).body;
  assert(saved.hasCredential);
  assert(!JSON.stringify(saved).includes(token));
  const raw = await MetaWorkspace.collection.findOne({ _id: "LOGIX" });
  assert(raw.credential && !raw.credential.includes(token));
  const list = await manager.get(base + "/accounts?after=next").expect(200);
  assert.equal(list.body.after, "next");
  await manager.get(base + "/accounts/123/pixels").expect(200);
  const pixel = (
    await manager
      .post(base + "/accounts/123/pixels")
      .send({ name: "Offer" })
      .expect(201)
  ).body;
  assert.deepEqual(pixel, { id: "9123", name: "Offer" });
  assert.deepEqual(
    calls.map(([path, method, after]) => [
      path.split("/").slice(2).join("/"),
      method,
      after,
    ]),
    [
      ["me/adaccounts", "GET", null],
      ["me/adaccounts", "GET", "next"],
      ["act_123/adspixels", "GET", null],
      ["act_123/adspixels", "POST", null],
    ],
  );
  await manager
    .put(base + "/connection")
    .send({ token: null, revision: saved.revision })
    .expect(200);
  assert(
    !(await MetaWorkspace.collection.findOne({ _id: "LOGIX" })).credential,
  );
  await manager.get(base + "/accounts").expect(409);
});
