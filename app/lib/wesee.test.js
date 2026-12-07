import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { buildQuery, buildSignedUrl, rfc3986Encode, WESEE_ENDPOINT } from "./wesee-sign.js";
import {
  displayNumber,
  displayBool,
  displayText,
  displayDate,
  isSaleActive,
  stockStatus,
  normalizeImages,
  formatProductCard,
  formatProductDetail,
} from "./wesee-format.js";

// ---------- Signing ----------

test("params are sorted by key and encoded RFC 3986", () => {
  assert.equal(buildQuery({ per_page: 20, page: 1, app_id: "zeelooloptical" }),
    "app_id=zeelooloptical&page=1&per_page=20");
  assert.equal(rfc3986Encode("a b!'()*~"), "a%20b%21%27%28%29%2A~");
});

test("empty and null params are left out of the query", () => {
  assert.equal(buildQuery({ page: 1, material: "", shape: null, color: undefined, genders: "Men" }),
    "genders=Men&page=1");
});

test("signature is HMAC-SHA256 of the query, uppercase hex, and sign is appended last", () => {
  const secret = "test-secret";
  const url = buildSignedUrl({
    params: { page: 1, per_page: 5 },
    secret,
    timestamp: 1700000000,
  });

  const query = "app_id=zeelooloptical&page=1&per_page=5&timestamp=1700000000";
  const expected = createHmac("sha256", secret).update(query).digest("hex").toUpperCase();

  assert.equal(url, `${WESEE_ENDPOINT}?${query}&sign=${expected}`);
  assert.match(expected, /^[0-9A-F]{64}$/);
});

test("sign is never included in its own signed string", () => {
  const url = buildSignedUrl({ params: { sign: "bogus", page: 1 }, secret: "s", timestamp: 1 });
  assert.equal(url.split("&sign=").length, 2);
  assert.ok(!url.includes("sign=bogus"));
});

test("signing without a secret throws", () => {
  assert.throws(() => buildSignedUrl({ params: {}, secret: "" }), /secret is missing/);
});

// ---------- Display rules ----------

test("empty values show a dash", () => {
  assert.equal(displayText(""), "-");
  assert.equal(displayText(null), "-");
  assert.equal(displayText(undefined), "-");
  assert.equal(displayNumber("   "), "-");
});

test("numeric strings drop trailing zeros", () => {
  assert.equal(displayNumber("134.0000"), "134");
  assert.equal(displayNumber("12.5000"), "12.5");
  assert.equal(displayNumber("0.0000"), "0");
  assert.equal(displayNumber("abc"), "abc");
});

test("yes/no fields show Yes/No", () => {
  assert.equal(displayBool("1"), "Yes");
  assert.equal(displayBool(true), "Yes");
  assert.equal(displayBool("0"), "No");
  assert.equal(displayBool(false), "No");
  assert.equal(displayBool(""), "-");
});

test("invalid dates fall back to the raw value, empty dates show a dash", () => {
  assert.equal(displayDate(""), "-");
  assert.equal(displayDate("not a date"), "not a date");
  assert.match(displayDate("2026-11-26"), /2026/);
});

test("sale is active only inside the promotion window", () => {
  const product = {
    sale_price: "80.0000",
    promotion_start_date: "2026-11-01",
    promotion_end_date: "2026-11-30",
  };
  assert.equal(isSaleActive(product, new Date("2026-11-15T12:00:00Z")), true);
  assert.equal(isSaleActive(product, new Date("2026-12-01T12:00:00Z")), false);
  assert.equal(isSaleActive(product, new Date("2026-10-31T12:00:00Z")), false);
});

test("sale needs a sale price and both promotion dates", () => {
  const now = new Date("2026-11-15T12:00:00Z");
  assert.equal(isSaleActive({ sale_price: "", promotion_start_date: "2026-11-01", promotion_end_date: "2026-11-30" }, now), false);
  assert.equal(isSaleActive({ sale_price: "80", promotion_start_date: "", promotion_end_date: "2026-11-30" }, now), false);
});

test("stock badge: >0 in stock, <=0 out of stock", () => {
  assert.deepEqual(stockStatus("7"), { label: "In stock (7)", tone: "success" });
  assert.deepEqual(stockStatus(0), { label: "Out of stock", tone: "critical" });
  assert.deepEqual(stockStatus("-3"), { label: "Out of stock", tone: "critical" });
  assert.equal(stockStatus("").label, "-");
});

test("images accept an array or a separated string", () => {
  assert.deepEqual(normalizeImages(["https://a/1.jpg", " ", "https://a/2.jpg"]), ["https://a/1.jpg", "https://a/2.jpg"]);
  assert.deepEqual(normalizeImages("https://a/1.jpg, https://a/2.jpg"), ["https://a/1.jpg", "https://a/2.jpg"]);
  assert.deepEqual(normalizeImages(null), []);
});

test("card shows the sale price only when the sale is active", () => {
  const product = {
    sku: "WS-1", name: "Round", price: "120.0000", sale_price: "90.0000",
    promotion_start_date: "2026-11-01", promotion_end_date: "2026-11-30",
    images_url: ["https://a/1.jpg"], inventory: "3",
  };
  const active = formatProductCard(product, new Date("2026-11-10T00:00:00Z"));
  assert.equal(active.price, "120");
  assert.equal(active.salePrice, "90");
  assert.equal(active.image, "https://a/1.jpg");
  assert.equal(formatProductCard(product, new Date("2026-12-10T00:00:00Z")).salePrice, null);
});

test("detail shows every field, including fields not in the known list", () => {
  const product = {
    id: 5, sku: "WS-1", name: "Round", price: "120.0000", inventory: "0",
    images_url: ["https://a/1.jpg"], weight: "12.5000", unit_of_weight: "g",
    clip: "1", some_new_field: "surprise", nested: { a: 1 },
  };
  const detail = formatProductDetail(product, new Date("2026-11-10T00:00:00Z"));
  const allRows = detail.sections.flatMap((s) => s.rows);

  assert.ok(allRows.find((r) => r.label === "Weight" && r.value === "12.5"));
  assert.ok(allRows.find((r) => r.label === "Spring hinge" && r.value === "-"));
  assert.ok(allRows.find((r) => r.label === "Clip" && r.value === "Yes"));
  assert.ok(allRows.find((r) => r.label === "some_new_field" && r.value === "surprise"));
  assert.ok(allRows.find((r) => r.label === "nested" && r.value === '{"a":1}'));
  assert.equal(detail.stock.label, "Out of stock");
  assert.deepEqual(detail.images, ["https://a/1.jpg"]);
});

// ---------- Documented filter values ----------

import { FILTERS, FILTER_OPTIONS } from "./wesee-filters.js";

test("every filter field has documented options, and no extra fields", () => {
  assert.deepEqual(Object.keys(FILTER_OPTIONS).sort(), [...FILTERS].sort());
  assert.ok(FILTER_OPTIONS.material.includes("Titaium"));
  assert.ok(FILTER_OPTIONS.shape.includes("Cateye"));
  assert.deepEqual(FILTER_OPTIONS.genders, ["Men", "Women"]);
});
