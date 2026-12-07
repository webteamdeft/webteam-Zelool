// Checks whether the Wesee third-party API returns products for this account.
// Usage (PowerShell):  $env:WESEE_SECRET = "..."; node scripts/wesee-check.mjs
// Usage (bash):        WESEE_SECRET="..." node scripts/wesee-check.mjs
// Uses Node built-ins only. The secret is read from the environment, never stored here.

import { buildSignedUrl } from "../app/lib/wesee-sign.js";

const secret = process.env.WESEE_SECRET;
if (!secret) {
  console.error("WESEE_SECRET is not set. Set it in your environment and run again.");
  process.exit(1);
}

const url = buildSignedUrl({
  params: { page: 1, per_page: 5 },
  secret,
});

let body;
try {
  const response = await fetch(url, { headers: { Accept: "application/json" } });
  const text = await response.text();
  try {
    body = JSON.parse(text);
  } catch {
    console.error(`Non-JSON response (HTTP ${response.status}): ${text.slice(0, 300)}`);
    process.exit(1);
  }
} catch (error) {
  console.error(`Request failed: ${error.message}`);
  process.exit(1);
}

if (body.code === 200) {
  const data = body.data ?? {};
  const total = Number(data.total ?? 0);

  if (total === 0) {
    console.log("No products");
    process.exit(0);
  }

  console.log(`Total products: ${data.total}`);

  // The list field name isn't documented in the request spec; accept the likely names.
  const items = data.list ?? data.items ?? data.products ?? data.data ?? [];
  for (const item of items) {
    const sku = item.sku ?? item.SKU ?? "";
    const name = item.name ?? item.title ?? "";
    const inventory = item.inventory ?? item.stock ?? item.quantity ?? "";
    console.log(`- sku: ${sku} | name: ${name} | inventory: ${inventory}`);
  }
  if (items.length === 0) {
    console.log("(total reported, but the list field was not found; raw data follows)");
    console.log(JSON.stringify(data, null, 2));
  }
} else {
  console.log(`Error ${body.code ?? "unknown"}: ${body.message ?? "no message"}`);
  process.exit(1);
}
