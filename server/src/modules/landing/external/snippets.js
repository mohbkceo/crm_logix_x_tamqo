// Ready-to-run examples. They only need the three server-side environment
// variables, and contain no credential.
export const SNIPPET_LANGUAGES = Object.freeze({
  fetch: { label: "JavaScript Fetch (server)", fence: "js" },
  node: { label: "Node.js", fence: "js" },
  axios: { label: "Axios", fence: "js" },
  curl: { label: "cURL", fence: "bash" },
});
const compact = (body) => JSON.stringify(body);
const indented = (body) => JSON.stringify(body, null, 2);

const NODE_SIGN = `const hash = createHash("sha256").update(body).digest("hex");
const signature = createHmac("sha256", process.env.LOGIX_ERP_PAGE_SECRET)
  .update(\`\${timestamp}.\${method}.\${path}.\${hash}\`)
  .digest("hex");`;

const intro = (imports, { method, path, body, idempotency }) => `${imports}

const method = "${method}";
const path = "${path}";
const body = ${body ? `JSON.stringify(${indented(body)})` : '""'};
const timestamp = Math.floor(Date.now() / 1000);
${NODE_SIGN}

const headers = {
  "X-Logix-Page": process.env.LOGIX_ERP_PAGE_ID,
  "X-Logix-Timestamp": String(timestamp),
  "X-Logix-Signature": signature,${body ? '\n  "Content-Type": "application/json",' : ""}${idempotency ? '\n  "Idempotency-Key": randomUUID(), // keep the same value when you retry' : ""}
};`;
const cryptoImport = (idempotency) => `import { createHash, createHmac${idempotency ? ", randomUUID" : ""} } from "node:crypto";`;
const quoted = (text) => `'${text.replace(/'/g, `'\\''`)}'`;

export function snippet(language, request) {
  const { method, path, query, body, idempotency } = request;
  const suffix = query ? `?${query}` : "";
  if (language === "fetch")
    return `${intro(`// Run on your server, never in the browser.\n${cryptoImport(idempotency)}`, request)}

const response = await fetch(process.env.LOGIX_ERP_URL + path${suffix ? ` + "${suffix}"` : ""}, { method, headers${body ? ", body" : ""} });
const data = await response.json();
console.log(response.status, data);`;
  if (language === "node")
    return `${intro(`${cryptoImport(idempotency)}\nimport http from "node:http";\nimport https from "node:https";`, request)}

const url = new URL(process.env.LOGIX_ERP_URL + path${suffix ? ` + "${suffix}"` : ""});
const client = url.protocol === "https:" ? https : http;
const request = client.request(url, { method, headers }, (response) => {
  const chunks = [];
  response.on("data", (chunk) => chunks.push(chunk));
  response.on("end", () => console.log(response.statusCode, JSON.parse(Buffer.concat(chunks).toString("utf8"))));
});
request.on("error", console.error);
request.end(body);`;
  if (language === "axios")
    return `${intro(`// Run on your server, never in the browser.\n${cryptoImport(idempotency)}\nimport axios from "axios";`, request)}

const response = await axios({
  method,
  url: process.env.LOGIX_ERP_URL + path${suffix ? ` + "${suffix}"` : ""},
  headers,${body ? "\n  data: body, // the exact string that was signed\n  transformRequest: [(data) => data]," : ""}
  validateStatus: () => true,
});
console.log(response.status, response.data);`;
  return `BODY=${body ? quoted(compact(body)) : "''"}
REQUEST_PATH='${path}'
TIMESTAMP=$(date +%s)
HASH=$(printf '%s' "$BODY" | openssl dgst -sha256 | sed 's/^.* //')
SIGNATURE=$(printf '%s' "$TIMESTAMP.${method}.$REQUEST_PATH.$HASH" | openssl dgst -sha256 -hmac "$LOGIX_ERP_PAGE_SECRET" | sed 's/^.* //')

curl -sS -X ${method} "$LOGIX_ERP_URL$REQUEST_PATH${suffix}" \\
  -H "X-Logix-Page: $LOGIX_ERP_PAGE_ID" \\
  -H "X-Logix-Timestamp: $TIMESTAMP" \\
  -H "X-Logix-Signature: $SIGNATURE"${idempotency ? ` \\\n  -H "Idempotency-Key: $(uuidgen)"` : ""}${body ? ` \\\n  -H "Content-Type: application/json" \\\n  --data-binary "$BODY"` : ""}`;
}

// Reusable server helper for the integration itself.
export const NODE_HELPER = `// logixErp.js: server only. Never import it from browser code.
import { createHash, createHmac } from "node:crypto";

export async function callErp(method, path, { query, body, idempotencyKey } = {}) {
  const { LOGIX_ERP_URL, LOGIX_ERP_PAGE_ID, LOGIX_ERP_PAGE_SECRET } = process.env;
  const fullPath = "/api/intake/v1" + path; // signed without the query string
  const payload = body === undefined ? "" : JSON.stringify(body);
  const timestamp = Math.floor(Date.now() / 1000);
  const hash = createHash("sha256").update(payload).digest("hex");
  const signature = createHmac("sha256", LOGIX_ERP_PAGE_SECRET)
    .update(\`\${timestamp}.\${method}.\${fullPath}.\${hash}\`)
    .digest("hex");
  const search = query ? "?" + new URLSearchParams(query) : "";
  const response = await fetch(LOGIX_ERP_URL + fullPath + search, {
    method,
    headers: {
      "X-Logix-Page": LOGIX_ERP_PAGE_ID,
      "X-Logix-Timestamp": String(timestamp),
      "X-Logix-Signature": signature,
      ...(payload ? { "Content-Type": "application/json" } : {}),
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    },
    body: payload || undefined,
    signal: AbortSignal.timeout(15000),
  });
  return { status: response.status, data: await response.json() };
}`;

export const PHP_HELPER = `<?php
// logix_erp.php: server only. Keep it outside the public web root.
function call_erp(string $method, string $path, ?array $body = null, array $query = [], ?string $idempotencyKey = null): array {
    $fullPath = '/api/intake/v1' . $path; // signed without the query string
    $payload = $body === null ? '' : json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    $timestamp = (string) time();
    $canonical = implode('.', [$timestamp, $method, $fullPath, hash('sha256', $payload)]);
    $headers = [
        'X-Logix-Page: ' . getenv('LOGIX_ERP_PAGE_ID'),
        'X-Logix-Timestamp: ' . $timestamp,
        'X-Logix-Signature: ' . hash_hmac('sha256', $canonical, getenv('LOGIX_ERP_PAGE_SECRET')),
    ];
    if ($payload !== '') $headers[] = 'Content-Type: application/json';
    if ($idempotencyKey) $headers[] = 'Idempotency-Key: ' . $idempotencyKey;
    $url = getenv('LOGIX_ERP_URL') . $fullPath . ($query ? '?' . http_build_query($query) : '');
    $request = curl_init($url);
    curl_setopt_array($request, [CURLOPT_CUSTOMREQUEST => $method, CURLOPT_HTTPHEADER => $headers, CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 15]);
    if ($payload !== '') curl_setopt($request, CURLOPT_POSTFIELDS, $payload);
    $answer = curl_exec($request);
    $status = curl_getinfo($request, CURLINFO_RESPONSE_CODE);
    curl_close($request);
    return ['status' => $status, 'data' => json_decode((string) $answer, true)];
}`;
