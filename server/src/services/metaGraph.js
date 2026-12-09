import { AppError, assert } from "../errors.js";

// Marketing API version for asset discovery, pixel creation and insights.
// Conversions API delivery uses each profile's own version.
export const MARKETING_GRAPH_VERSION =
  process.env.META_MARKETING_GRAPH_VERSION || process.env.META_GRAPH_VERSION || "v27.0";

// Meta error details without any token: message, code, subcode, trace id.
export function graphError(payload, status) {
  const e = payload?.error || {};
  return {
    message: String(e.message || (status ? `HTTP ${status}` : "Meta could not be reached."))
      .replace(/access_token=[^&\s"]+/gi, "access_token=[redacted]")
      .replace(/EAA[A-Za-z0-9]{10,}/g, "[redacted]")
      .slice(0, 300),
    code: Number.isFinite(e.code) ? e.code : undefined,
    subcode: Number.isFinite(e.error_subcode) ? e.error_subcode : undefined,
    fbtraceId: typeof e.fbtrace_id === "string" ? e.fbtrace_id : undefined,
    status,
  };
}

// Plain-language reason for the Meta error codes the ERP actually meets.
export function permissionHint(error) {
  switch (error?.code) {
    case 190:
      return "The token is invalid or expired. Generate a new one.";
    case 100:
      if (/permission/i.test(error.message))
        return "The token is valid but not authorized for this object. A Conversions API token from Events Manager can send events only; it cannot read datasets or ad accounts.";
      return "Meta rejected a parameter or field of this request.";
    case 200:
    case 10:
    case 294:
      return "The token lacks the Marketing API permission this request needs (ads_read for reading, ads_management for creating assets) or is not assigned to the ad account.";
    case 4:
    case 17:
    case 32:
    case 613:
      return "Meta rate limit reached. Try again later.";
    default:
      return "";
  }
}

const describe = (error) =>
  [error.message, error.code !== undefined && `code ${error.code}${error.subcode ? `/${error.subcode}` : ""}`,
    error.fbtraceId && `trace ${error.fbtraceId}`].filter(Boolean).join(" · ");

// Low-level GET for diagnostics. Never throws for Meta errors.
export async function graphGet(token, path, { version = MARKETING_GRAPH_VERSION, timeout = 8000 } = {}) {
  try {
    const response = await fetch(`https://graph.facebook.com/${version}/${path}`, {
      headers: { Authorization: "Bearer " + token },
      signal: AbortSignal.timeout(timeout),
      redirect: "error",
    });
    const payload = await response.json().catch(() => ({}));
    if (response.ok && !payload?.error) return { ok: true, status: response.status, data: payload };
    return { ok: false, error: graphError(payload, response.status) };
  } catch {
    return { ok: false, error: graphError(null, 0) };
  }
}

export async function metaRequest(token, edge, { after, name } = {}) {
  const url = new URL(`https://graph.facebook.com/${MARKETING_GRAPH_VERSION}/` + edge);
  const options = {
    headers: { Authorization: "Bearer " + token },
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  };
  if (name) {
    options.method = "POST";
    options.body = new URLSearchParams({ name });
  } else {
    url.search = new URLSearchParams({
      fields: "id,name",
      limit: "100",
      ...(after && { after }),
    });
  }
  let response, payload;
  try {
    response = await fetch(url, options);
    payload = await response.json();
  } catch {
    throw new AppError(
      name
        ? "Meta did not confirm creation. Refresh the pixel list before trying again."
        : "Meta could not be reached. Try again.",
      502,
    );
  }
  if (!response.ok || payload?.error) {
    const error = graphError(payload, response.status);
    const hint = permissionHint(error);
    throw Object.assign(
      new AppError(`Meta: ${describe(error)}${hint ? `. ${hint}` : ""}`, 502, "META_GRAPH_ERROR"),
      { meta: error },
    );
  }
  if (name) {
    assert(
      /^\d+$/.test(payload?.id),
      "Refresh the pixel list to check whether Meta created the pixel.",
      502,
    );
    return { id: String(payload.id), name };
  }
  assert(
    Array.isArray(payload?.data),
    "Meta returned an unexpected asset list.",
    502,
  );
  return {
    items: payload.data.map(({ id, name }) => ({ id, name })),
    after: payload.paging?.next ? payload.paging.cursors?.after || null : null,
  };
}
