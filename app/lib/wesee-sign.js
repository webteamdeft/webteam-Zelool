// Request signing for the Wesee third-party API. Dependency-free (Node built-ins only),
// so it can be used by the app server and by scripts/wesee-check.mjs.
//
// Signing rules (from the Wesee spec):
//   1. Sort params by key ascending, excluding "sign".
//   2. Build the query string with RFC 3986 encoding (PHP http_build_query + PHP_QUERY_RFC3986).
//   3. sign = HMAC-SHA256(secret, query string), uppercase hex.
//   4. URL = endpoint + "?" + query string + "&sign=" + sign
// Empty params (undefined, null, "") are left out of both the signature and the URL.

import { createHmac } from "node:crypto";

export const WESEE_ENDPOINT = "https://api.weseeoptical.com/api/third-party/products";
export const WESEE_APP_ID = "zeelooloptical";

// PHP rawurlencode: encodeURIComponent leaves ! ' ( ) * unencoded, so encode those too.
export function rfc3986Encode(value) {
  return encodeURIComponent(String(value)).replace(
    /[!'()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
}

export function isEmptyParam(value) {
  return value === undefined || value === null || String(value).trim() === "";
}

export function buildQuery(params) {
  return Object.keys(params)
    .filter((key) => key !== "sign" && !isEmptyParam(params[key]))
    .sort()
    .map((key) => `${rfc3986Encode(key)}=${rfc3986Encode(params[key])}`)
    .join("&");
}

export function signQuery(query, secret) {
  return createHmac("sha256", secret).update(query).digest("hex").toUpperCase();
}

export function buildSignedUrl({
  params = {},
  secret,
  timestamp = Math.floor(Date.now() / 1000), // Unix time in seconds
  endpoint = WESEE_ENDPOINT,
}) {
  if (!secret) throw new Error("Wesee secret is missing.");

  const query = buildQuery({ app_id: WESEE_APP_ID, ...params, timestamp });
  return `${endpoint}?${query}&sign=${signQuery(query, secret)}`;
}
