import { AppError, assert } from "../errors.js";

export async function metaRequest(token, edge, { after, name } = {}) {
  const url = new URL("https://graph.facebook.com/v26.0/" + edge);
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
  assert(
    response.ok && !payload?.error,
    payload?.error?.code === 190
      ? "Meta rejected the token. Reconnect with a valid token."
      : "Meta could not complete this request. Check account permissions and API limits.",
    502,
  );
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
