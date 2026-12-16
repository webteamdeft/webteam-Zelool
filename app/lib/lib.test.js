import { test } from "node:test";
import assert from "node:assert/strict";
import { calculatePrice } from "./pricing.js";
import { normalizeStock, resolveStatus, isMissingProductError } from "./inventory.js";
import { parseFeed, parseCsvRows, contentHash } from "./feed.js";
import { resolveDetails, buildMetafields, resolveName, resolveSource } from "./frame-details.js";

// ---------- Pricing ----------

test("85% markup rounds UP to the next whole dollar", () => {
  assert.equal(calculatePrice(10, 85), 19); // 18.50 -> 19
  assert.equal(calculatePrice(12.34, 85), 23); // 22.829 -> 23
  assert.equal(calculatePrice(100, 85), 185); // 185.00 stays 185
});

test("floating point noise does not add an extra dollar", () => {
  assert.equal(calculatePrice(20, 85), 37); // 20 * 1.85 = 37.00000000000001 in JS
});

test("zero source price gives zero", () => {
  assert.equal(calculatePrice(0, 85), 0);
});

test("markup is configurable", () => {
  assert.equal(calculatePrice(10, 50), 15);
  assert.equal(calculatePrice(10, "85"), 19);
});

test("invalid inputs throw", () => {
  assert.throws(() => calculatePrice(-1, 85), /Invalid source price/);
  assert.throws(() => calculatePrice("abc", 85), /Invalid source price/);
  assert.throws(() => calculatePrice(10, -5), /Invalid markup/);
});

// ---------- Inventory rules ----------

test("negative stock is pushed as 0 with a warning", () => {
  const result = normalizeStock(-3);
  assert.equal(result.quantity, 0);
  assert.equal(result.isOutOfStock, true);
  assert.match(result.warning, /negative/);
});

test("zero stock is pushed as 0 without a warning", () => {
  const result = normalizeStock(0);
  assert.equal(result.quantity, 0);
  assert.equal(result.isOutOfStock, true);
  assert.equal(result.warning, null);
});

test("positive stock is pushed unchanged", () => {
  const result = normalizeStock(7);
  assert.equal(result.quantity, 7);
  assert.equal(result.isOutOfStock, false);
});

test("new products are always created as DRAFT", () => {
  assert.equal(resolveStatus({ isNew: true, currentStatus: "ACTIVE", isOutOfStock: false, outOfStockAction: "keep" }), "DRAFT");
});

test("out-of-stock active product goes to DRAFT only when rule is 'draft'", () => {
  assert.equal(resolveStatus({ currentStatus: "ACTIVE", isOutOfStock: true, outOfStockAction: "draft" }), "DRAFT");
  assert.equal(resolveStatus({ currentStatus: "ACTIVE", isOutOfStock: true, outOfStockAction: "keep" }), "ACTIVE");
});

test("a DRAFT product stays DRAFT when stock returns (client publishes manually)", () => {
  assert.equal(resolveStatus({ currentStatus: "DRAFT", isOutOfStock: false, outOfStockAction: "draft" }), "DRAFT");
});

// ---------- CSV parsing ----------

test("CSV handles quoted commas, escaped quotes and CRLF", () => {
  const rows = parseCsvRows('sku,name,price\r\nA1,"Round, Gold",10\r\nA2,"Say ""hi""",12\r\n');
  assert.deepEqual(rows, [
    { sku: "A1", name: "Round, Gold", price: "10" },
    { sku: "A2", name: 'Say "hi"', price: "12" },
  ]);
});

test("CSV throws on an unclosed quote", () => {
  assert.throws(() => parseCsvRows('sku,name\nA1,"oops'), /Unclosed quote/);
});

// ---------- Feed parsing ----------

test("CSV headers are matched case-insensitively (Google Sheets layout)", () => {
  const { items, errors } = parseFeed(
    String.fromCharCode(0xfeff) + "SKU,name,Price,stock,images\n" +
      "WJGM661730-02,Wholesale Square Metal Frames,6,20,https://cdn.example/a.jpg\n" +
      "WJGM661730-03, Other Frame ,$7.50,3,",
  );
  assert.deepEqual(errors, []);
  assert.equal(items.length, 2);
  assert.equal(items[0].sku, "WJGM661730-02");
  assert.equal(items[0].price, 6);
  assert.equal(items[0].stock, 20);
  assert.deepEqual(items[0].images, ["https://cdn.example/a.jpg"]);
  assert.equal(items[1].price, 7.5);
});

test("a sheet with only SKUs is accepted; price, stock and images come from Wesee during sync", () => {
  const { items, errors } = parseFeed("SKU\nFA0457-02\nVFP0306-03\n");
  assert.deepEqual(errors, []);
  assert.deepEqual(items[0], {
    sku: "FA0457-02", name: "", price: null, stock: null, images: [], specs: {}, description: "",
    details: { material: null, frameSize: null, frameSpec: null },
  });
});

test("a price that is filled in but not a number is still rejected", () => {
  const { errors } = parseFeed("sku,price\nA1,abc");
  assert.match(errors[0].message, /Invalid price/);
});

test("resolveSource: the sheet wins for price, stock and images", () => {
  assert.deepEqual(
    resolveSource(
      { price: 5, stock: 2, images: ["https://s/a.jpg"] },
      { price: "9.1300", inventory: "6", images_url: "https://w/a.jpg" },
      { sourcePrice: 1, sourceStock: 1, images: '["https://f/a.jpg"]' },
    ),
    { price: 5, stock: 2, images: ["https://s/a.jpg"] },
  );
});

test("resolveSource: blanks in the sheet are filled from Wesee", () => {
  assert.deepEqual(
    resolveSource(
      { price: null, stock: null, images: [] },
      { price: "9.1300", inventory: "6.0000", images_url: ["https://w/a.jpg", "not-a-url"] },
      null,
    ),
    { price: 9.13, stock: 6, images: ["https://w/a.jpg"] },
  );
});

test("resolveSource: with Wesee unavailable, the values saved in the app are used", () => {
  assert.deepEqual(
    resolveSource({ price: null, stock: null, images: [] }, null, {
      sourcePrice: 9.13, sourceStock: 6, images: '["https://f/a.jpg"]',
    }),
    { price: 9.13, stock: 6, images: ["https://f/a.jpg"] },
  );
  assert.deepEqual(resolveSource({ price: null, stock: null, images: [] }, null, null), {
    price: null, stock: 0, images: [],
  });
});

test("resolveSource: a sheet stock of 0 is kept and not replaced by Wesee stock", () => {
  assert.equal(resolveSource({ price: 5, stock: 0, images: [] }, { inventory: "9" }, null).stock, 0);
});

test("JSON feed is normalized", () => {
  const { items, errors } = parseFeed(
    JSON.stringify([
      {
        sku: " Z-100 ",
        name: "Round Frame",
        price: "10",
        stock: "5",
        images: ["https://img.example/a.jpg", "not-a-url"],
        specs: { Material: "Titanium" },
      },
    ]),
  );
  assert.equal(errors.length, 0);
  assert.equal(items[0].sku, "Z-100");
  assert.equal(items[0].price, 10);
  assert.equal(items[0].stock, 5);
  assert.deepEqual(items[0].images, ["https://img.example/a.jpg"]);
  assert.deepEqual(items[0].specs, { Material: "Titanium" });
});

test("CSV feed with pipe-separated images and key:value specs", () => {
  const csv = [
    "sku,name,price,stock,images,specs",
    'A1,Square,20,3,"https://x.test/1.jpg|https://x.test/2.jpg","Material: Acetate | Width: 140mm"',
  ].join("\n");
  const { items, errors } = parseFeed(csv);
  assert.equal(errors.length, 0);
  assert.equal(items[0].images.length, 2);
  assert.deepEqual(items[0].specs, { Material: "Acetate", Width: "140mm" });
});

test("bad rows are reported but do not stop good rows", () => {
  const { items, errors } = parseFeed(
    JSON.stringify([
      { sku: "OK", name: "Good", price: 5, stock: 1 },
      { name: "No sku", price: 5 },
      { sku: "NOPRICE", name: "Bad", price: "abc" },
      { sku: "NONAME", price: 5 },
    ]),
  );
  // A row without a name is no longer a bad row: its name comes from Wesee during sync.
  assert.deepEqual(items.map((i) => i.sku), ["OK", "NONAME"]);
  assert.equal(errors.length, 2);
  assert.equal(errors[0].sku, null);
  assert.match(errors[1].message, /Invalid price/);
});

test("duplicate SKUs in the feed keep the first occurrence", () => {
  const { items, errors } = parseFeed(
    JSON.stringify([
      { sku: "DUP", name: "First", price: 5 },
      { sku: "DUP", name: "Second", price: 6 },
    ]),
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].name, "First");
  assert.match(errors[0].message, /Duplicate SKU/);
});

test("empty and invalid feeds return an error instead of throwing", () => {
  assert.equal(parseFeed("").errors[0].message, "Feed is empty.");
  assert.match(parseFeed("[not json").errors[0].message, /Could not parse feed/);
  assert.match(parseFeed('{"a":1}').errors[0].message, /array/);
});

test("content hash changes when content changes and is stable otherwise", () => {
  const a = contentHash({ name: "A", price: 19 });
  assert.equal(a, contentHash({ name: "A", price: 19 }));
  assert.notEqual(a, contentHash({ name: "A", price: 20 }));
});

test("spec example: $10.87 at 85% becomes $21", () => {
  assert.equal(calculatePrice(10.87, 85), 21); // 10.87 * 1.85 = 20.1095 -> up to 21
});

// ---------- Frame details from the feed sheet -> Shopify metafields ----------

test("feed reads Frame Material / Frame Size / Frame Spec columns, including the sheet's typo", () => {
  const { items, errors } = parseFeed(
    "ID,Frame SKU,Name,Price,Fame Material,Frame Size,Frame Spec\n" +
      "1,A1,Frame,10,Acetate,52-18-140,Round · Black\n",
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(items[0].details, { material: "Acetate", frameSize: "52-18-140", frameSpec: "Round · Black" });
});

test("feed details are null when the columns are blank or missing", () => {
  const { items } = parseFeed("sku,name,price,Frame Material\nA1,Frame,10,\n");
  assert.deepEqual(items[0].details, { material: null, frameSize: null, frameSpec: null });
});

test("resolveDetails: the sheet wins, Wesee fills the blanks", () => {
  assert.deepEqual(
    resolveDetails(
      { material: "Acetate", frameSize: null, frameSpec: "  " },
      { material: "Metal", frameSize: "52-18-140", frameSpec: null },
    ),
    { material: "Acetate", frameSize: "52-18-140", frameSpec: null },
  );
  assert.deepEqual(resolveDetails(undefined, undefined), { material: null, frameSize: null, frameSpec: null });
});

test("buildMetafields sends only the values that exist", () => {
  assert.deepEqual(buildMetafields({ material: "Acetate", frameSize: null, frameSpec: "Round" }), [
    { namespace: "custom", key: "frame_material", type: "single_line_text_field", value: "Acetate" },
    { namespace: "custom", key: "frame_spec", type: "single_line_text_field", value: "Round" },
  ]);
  assert.deepEqual(buildMetafields({ material: null, frameSize: null, frameSpec: null }), []);
});

test("a feed row without a name is accepted; the name comes from Wesee during sync", () => {
  const { items, errors } = parseFeed("ID,Frame SKU,Price,Markup\n10216,WJGM661730-02,6.00,11.10\n");
  assert.deepEqual(errors, []);
  assert.equal(items[0].sku, "WJGM661730-02");
  assert.equal(items[0].name, "");
});

test("resolveName: sheet name first, then the saved name, then Wesee, else null", () => {
  assert.equal(resolveName("Sheet", "Saved", "Wesee"), "Sheet");
  assert.equal(resolveName("  ", "Saved", "Wesee"), "Saved");
  assert.equal(resolveName("", null, " Wesee "), "Wesee");
  assert.equal(resolveName("", undefined, ""), null);
});

test("isMissingProductError spots a product that was deleted in Shopify", () => {
  assert.equal(
    isMissingProductError([{ message: "Resource matching the identifier was not found.", code: null }]),
    true,
  );
  assert.equal(isMissingProductError([{ message: "Product does not exist", code: "PRODUCT_DOES_NOT_EXIST" }]), true);
  assert.equal(isMissingProductError([{ message: "Title can't be blank", code: "BLANK" }]), false);
  assert.equal(isMissingProductError([]), false);
  assert.equal(isMissingProductError(undefined), false);
});
