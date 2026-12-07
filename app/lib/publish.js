// Pure helpers for publishing. Safe for both server and browser.

export const MAX_PUBLISH_PER_REQUEST = 200;

// Accepts SKUs separated by commas, spaces, semicolons or new lines.
// Returns unique, trimmed SKUs in the order first seen.
export function parseSkuSelection(...inputs) {
  const seen = new Set();
  const skus = [];
  for (const input of inputs.flat()) {
    if (input === undefined || input === null) continue;
    for (const part of String(input).split(/[\s,;]+/)) {
      const sku = part.trim();
      if (sku && !seen.has(sku)) {
        seen.add(sku);
        skus.push(sku);
      }
    }
  }
  return skus;
}

// Shopify status -> label shown to the client.
export function statusLabel(shopifyStatus) {
  switch (shopifyStatus) {
    case "ACTIVE":
      return { label: "Published", tone: "success" };
    case "DRAFT":
      return { label: "Draft", tone: "warning" };
    case "ARCHIVED":
      return { label: "Archived", tone: "neutral" };
    default:
      return { label: "Not in Shopify", tone: "neutral" };
  }
}

// Filter tabs on the Products page.
export const STATUS_FILTERS = {
  all: null,
  draft: "DRAFT",
  published: "ACTIVE",
};
