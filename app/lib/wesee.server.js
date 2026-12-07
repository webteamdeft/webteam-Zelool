// Server-only Wesee API client. WESEE_SECRET is read here and never sent to the browser.
import { buildSignedUrl } from "./wesee-sign.js";

import { FILTERS } from "./wesee-filters.js";
export { FILTERS };

// Reads ?page, ?per_page and the filters from a URL's search params.
export function parseListParams(searchParams) {
  const int = (value, fallback, min, max) => {
    const n = Number.parseInt(value ?? "", 10);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };

  const filters = {};
  for (const field of FILTERS) {
    const value = searchParams.get(field)?.trim();
    if (value) filters[field] = value;
  }

  return {
    page: int(searchParams.get("page"), 1, 1, 100000),
    perPage: int(searchParams.get("per_page"), 20, 1, 100),
    filters,
  };
}

const REQUEST_TIMEOUT_MS = 30_000;

export class WeseeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "WeseeError";
    this.code = code;
  }
}

async function callWesee(params) {
  const secret = process.env.WESEE_SECRET;
  if (!secret) throw new WeseeError("CONFIG", "WESEE_SECRET is not set on the server.");

  const url = buildSignedUrl({ params, secret });

  let response;
  try {
    response = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new WeseeError("NETWORK", `Could not reach Wesee: ${error.message}`);
  }

  let body;
  try {
    body = await response.json();
  } catch {
    throw new WeseeError("BAD_RESPONSE", `Wesee returned a non-JSON response (HTTP ${response.status}).`);
  }

  if (body.code !== 200) {
    throw new WeseeError(body.code ?? "UNKNOWN", body.message ?? "Unknown error from Wesee.");
  }
  return body.data ?? {};
}

// params: { page, perPage, filters: { material, shape, ... } }. Empty filters are dropped.
export async function getProducts({ page = 1, perPage = 20, filters = {} } = {}) {
  const data = await callWesee({
    page,
    per_page: perPage,
    ...Object.fromEntries(FILTERS.map((f) => [f, filters[f]])),
  });

  const items = Array.isArray(data.items) ? data.items : [];
  const total = Number(data.total ?? 0);
  return {
    items,
    total,
    page: Number(data.page ?? page),
    lastPage: Number(data.last_page ?? Math.max(1, Math.ceil(total / perPage))),
  };
}

export async function getProductBySku(sku) {
  const data = await callWesee({ sku });
  const items = Array.isArray(data.items) ? data.items : [];
  const match = items.find((item) => String(item.sku ?? "") === sku);
  if (!match) throw new WeseeError("NOT_FOUND", `No product with SKU ${sku}.`);
  return match;
}

// Turns a failed Wesee call into a JSON error response for the /api routes.
export function errorResponse(error) {
  if (error instanceof WeseeError) {
    const status = error.code === "CONFIG" ? 500 : error.code === "NOT_FOUND" ? 404 : 502;
    return Response.json({ error: { code: error.code, message: error.message } }, { status });
  }
  return Response.json({ error: { code: "INTERNAL", message: "Unexpected server error." } }, { status: 500 });
}
