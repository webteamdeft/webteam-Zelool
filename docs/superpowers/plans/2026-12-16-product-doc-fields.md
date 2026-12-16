# Product Doc Fields Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show Image, Wesee ID, Material, Frame Size and Frame Spec for every product on the Products list, filled in from the Wesee catalog.

**Architecture:** Five new nullable columns on `Frame`, kept apart from `Frame.specs` (which the sync overwrites). A pure formatter turns a Wesee product into the four display values. Details are saved when a frame is added from Wesee, and a button on the Products page fills them in for frames that predate this change.

**Tech Stack:** React Router 7, Prisma 6 (PostgreSQL), `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-16-product-doc-fields-design.md`

## Global Constraints

- Nothing is sent to Shopify. `app/lib/sync.server.js` and `app/lib/publish.server.js` are not touched.
- `Frame.specs` is not read or written by this change.
- Pricing rule unchanged (`app/lib/pricing.js` not touched).
- Blank values display as `-`.
- No new dependencies.

## Review Focus

1. Wesee returns measurements as strings with trailing zeros (`"52.0000"`): size shows `52-18-140`. Test in Task 1.
2. One of the three measurements is blank: Frame Size is null, never `52--140`. Test in Task 1.
3. Wesee does not know a SKU that came from the supplier feed: the frame is stamped and not retried on every click. Covered by the `planFill` test in Task 2.
4. Wesee is down or `WESEE_SECRET` is missing mid-fill: the run stops, nothing is stamped, the page shows the error. Covered by the `planFill` test in Task 2.
5. A frame with no images: the thumbnail cell shows `-`, not a broken image. Checked by hand in Task 3.

---

### Task 1: Formatter `frameDetails`

**Files:**
- Modify: `app/lib/wesee-format.js`
- Test: `app/lib/wesee.test.js`

**Interfaces:**
- Produces: `frameDetails(product) -> { weseeId: string|null, material: string|null, frameSize: string|null, frameSpec: string|null }`

- [ ] **Step 1: Write the failing tests** (add `frameDetails` to the existing import)

```js
test("frameDetails builds size and spec from Wesee fields", () => {
  assert.deepEqual(
    frameDetails({
      id: 10216, material: " Metal ", shape: "Rectangle", frame_type: "Full rim", color: "Black",
      lens_width: "52.0000", frame_bridge: "18.0000", temple_length: "140",
    }),
    { weseeId: "10216", material: "Metal", frameSize: "52-18-140", frameSpec: "Rectangle · Full rim · Black" },
  );
});

test("frameDetails returns null for anything Wesee leaves blank", () => {
  assert.deepEqual(
    frameDetails({ lens_width: "52", frame_bridge: "", temple_length: "140", shape: "", color: "Black" }),
    { weseeId: null, material: null, frameSize: null, frameSpec: "Black" },
  );
  assert.deepEqual(frameDetails({}), { weseeId: null, material: null, frameSize: null, frameSpec: null });
});
```

- [ ] **Step 2:** Run `npm test`. Expected: FAIL, `frameDetails` is not exported.
- [ ] **Step 3:** Implement `frameDetails` in `app/lib/wesee-format.js` using the existing `isBlank` and `displayNumber` helpers. Size order is `lens_width-frame_bridge-temple_length`; spec order is `shape`, `frame_type`, `color`.
- [ ] **Step 4:** Run `npm test`. Expected: all pass.

### Task 2: Columns, save on add, fill-in for existing frames

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/20261216000000_frame_details/migration.sql`
- Modify: `app/lib/frame-import.server.js`
- Modify: `app/lib/wesee-format.js` (pure `planFill`), test in `app/lib/wesee.test.js`

**Interfaces:**
- Consumes: `frameDetails` (Task 1)
- Produces:
  - `Frame` columns `weseeId String?`, `material String?`, `frameSize String?`, `frameSpec String?`, `detailsFetchedAt DateTime?`
  - `planFill(outcome) -> { action: "save", data } | { action: "stamp" } | { action: "stop", message }` where `outcome` is `{ product }` or `{ error: { code, message } }`. `NOT_FOUND` -> `stamp`; any other error -> `stop`; a product -> `save` with `frameDetails(product)` plus `images` (array from `normalizeImages`).
  - `fillFrameDetails({ limit = 100 }) -> { filled: number, notFound: number, remaining: number, error: string|null }`

- [ ] **Step 1: Write the failing test**

```js
test("planFill saves a found product, stamps an unknown SKU and stops on an outage", () => {
  const saved = planFill({ product: { id: 7, material: "Acetate", images_url: "https://x/a.jpg" } });
  assert.equal(saved.action, "save");
  assert.equal(saved.data.weseeId, "7");
  assert.deepEqual(saved.data.images, ["https://x/a.jpg"]);
  assert.deepEqual(planFill({ error: { code: "NOT_FOUND", message: "no" } }), { action: "stamp" });
  assert.deepEqual(planFill({ error: { code: "NETWORK", message: "down" } }), { action: "stop", message: "down" });
});
```

- [ ] **Step 2:** Run `npm test`. Expected: FAIL, `planFill` is not exported.
- [ ] **Step 3:** Implement `planFill` in `app/lib/wesee-format.js`.
- [ ] **Step 4:** Add the five columns to `model Frame` and write the migration as five `ALTER TABLE "Frame" ADD COLUMN ...` statements (`TEXT` x4, `TIMESTAMP(3)`), all nullable. Run `npx prisma generate`. Expected: client generated without errors.
- [ ] **Step 5:** In `addFrameFromWesee`, spread `frameDetails(product)` and `detailsFetchedAt: new Date()` into the `create` data.
- [ ] **Step 6:** Implement `fillFrameDetails` in `app/lib/frame-import.server.js`: take up to `limit` frames with `detailsFetchedAt: null` ordered by SKU, look them up with `getProductBySku` five at a time, apply `planFill`. On `save`, write the four details and `detailsFetchedAt`, and write `images` only when the frame's stored images are `"[]"`. On `stop`, end the run and return the message in `error`. `remaining` is a fresh count of `detailsFetchedAt: null`.
- [ ] **Step 7:** Run `npm test`. Expected: all pass.

### Task 3: Products page

**Files:**
- Modify: `app/routes/app.products.jsx`
- Modify: `docs/OPERATIONS.md`

**Interfaces:**
- Consumes: Task 2 columns and `fillFrameDetails`

- [ ] **Step 1:** Loader: add `weseeId`, `material`, `frameSize`, `frameSpec` and `image` (first URL of the stored images JSON, or null) to each frame, and `missingDetails` (count of `detailsFetchedAt: null`) to the result.
- [ ] **Step 2:** Action: intent `fill-details` calls `fillFrameDetails({ limit: 100 })` and returns `{ fillResult }`; a thrown error returns `{ fillResult: { error } }`.
- [ ] **Step 3:** Table: header and cells in this order: checkbox, Image, ID, SKU, Name, Material, Size, Spec, Source, Price, Locked, Stock, Status, save. Thumbnail is a 40x40 `<img>` with `object-fit: contain`, `loading="lazy"`, empty `alt`; blanks show `-`.
- [ ] **Step 4:** Above the table, when `missingDetails > 0`, show a button `Fill in details from Wesee (N)` (its own fetcher, disabled while running) and a line with the result: `Filled X, not in Wesee Y, Z still to do.` or the error.
- [ ] **Step 5:** Add a short "Product details" paragraph to `docs/OPERATIONS.md` describing the columns and the button.
- [ ] **Step 6:** Run `npm test`, `npm run lint` and `npm run build`. Expected: all succeed.
- [ ] **Step 7:** Hand check in the running app: columns render, a frame with no image shows `-`, the button fills the 18 sheet SKUs.
