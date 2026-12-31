import { randomUUID } from "node:crypto";
import { AppError, assert } from "../../../errors.js";
import { API_PATH, endpointById } from "../../../services/intake/intakeContract.js";
import { intakeSecretOf, signIntake, verifyIntake } from "../../../services/intake/intakeService.js";
import { executeEndpoint } from "./api.js";
import { contextOf } from "./service.js";
import { exampleRequests, isTestable } from "./docs.js";
import { recordRequest } from "./log.js";

// Self-tests started from the ERP. A request is signed with the page's
// stored secret and takes the same path as a request of the website: same
// authentication, same handlers. Endpoints that record data are refused;
// /test/orders simulates them.
export async function runSelfTest(page, { endpoint: id, params, query, body, type }) {
  const endpoint = endpointById[id];
  assert(endpoint, "Unknown endpoint.", 404);
  assert(isTestable(id), "This endpoint records real data. Use the order simulation instead.", 409);
  const ctx = await contextOf(page);
  assert(endpoint.available(ctx.capabilities), "This endpoint is not enabled by the configuration of this page.", 409);
  const secret = await intakeSecretOf(page._id);
  assert(secret, "Generate the secret first.", 409, "NO_SECRET");
  const example = (await exampleRequests(ctx))[id] || {};
  const request = { params: { ...example.params, ...params }, query: { ...example.query, ...query }, body: body ?? example.simulations?.[type] ?? example.body };
  const path = endpoint.path.replace(/:(\w+)/g, (_, name) => encodeURIComponent(request.params[name] ?? ""));
  const raw = request.body ? JSON.stringify(request.body) : "";
  assert(raw.length <= 16384, "The request is too large.", 413);
  const timestamp = Math.floor(Date.now() / 1000);
  const headers = {
    "x-logix-page": String(page._id), "x-logix-timestamp": String(timestamp),
    "x-logix-signature": signIntake(secret, { timestamp, method: endpoint.method, path: API_PATH + path, body: raw }),
  };
  const started = Date.now();
  const requestId = randomUUID();
  let status, answer, failure, found;
  try {
    found = await verifyIntake({ method: endpoint.method, baseUrl: API_PATH, path, body: Buffer.from(raw), get: (name) => headers[name.toLowerCase()] });
    ({ status, body: answer } = await executeEndpoint(id, found, { ...request, body: request.body || {}, idempotencyKey: randomUUID() }));
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    failure = error;
    status = error.status;
    answer = {
      code: error.code, message: error.message, ...(error.errors ? { errors: error.errors } : {}),
      ...(error.problems ? { details: error.problems.map(({ field, code, message, path: at }) => ({ field, code, message, path: at })) } : {}), ...(error.quote ? { quote: error.quote } : {}),
    };
  }
  const ms = Date.now() - started;
  await recordRequest({ found, landingPageId: page._id, endpoint: id, method: endpoint.method, path, status, ms, requestId, kind: "SELF_TEST", error: failure });
  return { ok: status < 400, status, ms, requestId, request: { method: endpoint.method, path: API_PATH + path, query: request.query, body: request.body || null }, response: answer };
}
