# Product doc fields on the Products list

Date: 2026-12-16. Size: small change.

## Intent

The client shared a product sheet with the columns ID, Frame SKU, Image, Price, Frame Material,
Frame Size, Frame Spec and Markup. The Image, Material, Size and Spec columns are blank in the
sheet. The Products list in the app should show the same fields for every product, filled in
from the Wesee catalog, so the client can read the app the way they read their sheet.

## Goals

- The Products list shows, per product: thumbnail, Wesee ID, Material, Frame Size, Frame Spec,
  next to the existing SKU, Name, Source, Price, Locked, Stock, Status columns.
- The doc's "Price" is the existing Source column; the doc's "Markup" is the existing Price column.
- New products get these details when they are added from Wesee.
- Products already on the list can be filled in with one button.

## Non-goals

- Nothing changes in Shopify: no description, metafield or price changes.
- The pricing rule stays as it is (source x 1.85, rounded up to a whole dollar). The sheet's
  Markup column is the unrounded figure; this difference is reported to the client, not changed.
- The sheet itself is not imported. Its 18 rows are the same SKUs and prices as `frame-prices.csv`.

## Anti-goal

The sync must not wipe these details. The existing `Frame.specs` column is overwritten from the
supplier feed on every sync and feeds the Shopify description, so the new details do not go there.

## Approaches

1. **New columns on `Frame`, filled from Wesee (picked).** Survives syncs, list stays a plain
   database read, one migration.
2. Reuse `Frame.specs`. Rejected: sync overwrites it, and it would change Shopify descriptions.
3. Look Wesee up live on every page load. Rejected: 50 signed API calls per page view.

## Design

- **Data** (`prisma/schema.prisma`, new migration): `weseeId String?`, `material String?`,
  `frameSize String?`, `frameSpec String?`, `detailsFetchedAt DateTime?` on `Frame`.
- **Formatting** (`app/lib/wesee-format.js`, pure, unit tested): `frameDetails(product)` returns
  `{ weseeId, material, frameSize, frameSpec }`.
  - Frame Size: `lens_width-frame_bridge-temple_length`, e.g. `52-18-140`. Trailing zeros dropped
    (`52.0000` -> `52`). Null unless all three are present.
  - Frame Spec: shape, frame type and colour joined with ` · `, blanks skipped. Null if all blank.
  - Material and ID: trimmed text, null if blank.
- **Adding from Wesee** (`app/lib/frame-import.server.js`): saves the details and
  `detailsFetchedAt` on create. Also exports `fillFrameDetails({ limit })`: takes frames with
  `detailsFetchedAt` null, looks each up in Wesee five at a time, saves details (and images when
  the frame has none), and stamps `detailsFetchedAt` even when Wesee has no such SKU, so it is
  not retried on every click. A Wesee outage (network or config error) stops the run without
  stamping. Returns `{ filled, notFound, remaining }`.
- **Products page** (`app/routes/app.products.jsx`): new columns Image (40px thumbnail, first
  image), ID, Material, Size, Spec; blanks show "-". When any product is missing details, a
  "Fill in details from Wesee (N)" button runs `fillFrameDetails` for up to 100 products and
  reports the result.
- **Docs**: a line in `docs/OPERATIONS.md` and `CHANGELOG.md`.

## Update, same day: send the three details to Shopify

The client then asked for Frame Material, Frame Size and Frame Spec to show in Shopify admin after
a sync. This replaces the "nothing changes in Shopify" non-goal for those three fields only.

- **Source (picked: both):** the feed sheet value when the cell is filled in, otherwise Wesee's.
  Sheet-only was rejected because the sheet's columns are blank today; Wesee-only because the
  client could not correct a value.
- **Feed** (`app/lib/feed.js`): optional columns `Frame Material` (also `Fame Material`, as the
  sheet spells it), `Frame Size`, `Frame Spec`; `Frame SKU` accepted as the SKU column.
- **Storage**: `feedMaterial`, `feedFrameSize`, `feedFrameSpec` on `Frame`, apart from the Wesee
  columns, so clearing a sheet cell falls back to Wesee.
- **Shopify** (`app/lib/sync.server.js`, `app/lib/frame-details.js`): product metafields
  `custom.frame_material`, `custom.frame_size`, `custom.frame_spec`, single line text, sent in the
  existing `productSet` call. Definitions are created pinned at the start of each sync; an existing
  one is ignored. Blank on both sides sends nothing and does not clear a value already in Shopify.
- **Wesee during sync**: a product never looked up is looked up once; after the first Wesee outage
  in a run no more lookups are tried, and the sync carries on with sheet values.
- The Products list shows the same winning value. Image and Wesee ID stay in the app only.

## Left to the builder

Column order and exact styling, following the existing inline-style table.
