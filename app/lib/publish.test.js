import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSkuSelection, statusLabel, STATUS_FILTERS } from "./publish.js";

test("SKU selection splits on commas, spaces and new lines, trims, and de-duplicates", () => {
  assert.deepEqual(
    parseSkuSelection("WS-1, WS-2\nWS-3  ;WS-1"),
    ["WS-1", "WS-2", "WS-3"],
  );
});

test("SKU selection merges several inputs, keeping the first occurrence order", () => {
  assert.deepEqual(parseSkuSelection(["A1", "B2"], "B2, C3"), ["A1", "B2", "C3"]);
  assert.deepEqual(parseSkuSelection(["", "  "], ""), []);
});

test("Shopify statuses map to client labels", () => {
  assert.equal(statusLabel("ACTIVE").label, "Published");
  assert.equal(statusLabel("DRAFT").label, "Draft");
  assert.equal(statusLabel("ARCHIVED").label, "Archived");
  assert.equal(statusLabel(null).label, "Not in Shopify");
});

test("status filter tabs map to Shopify statuses", () => {
  assert.equal(STATUS_FILTERS.draft, "DRAFT");
  assert.equal(STATUS_FILTERS.published, "ACTIVE");
  assert.equal(STATUS_FILTERS.all, null);
});
