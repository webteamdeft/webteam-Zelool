import { useEffect, useState } from "react";
import { useFetcher, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { getSettings, saveSettings } from "../lib/settings.server";
import { calculatePrice } from "../lib/pricing.js";

// Field reference for the Feed source section. Names match app/lib/feed.js.
const FEED_FIELDS = [
  {
    name: "sku",
    alias: "SKU",
    meaning: "Your unique product code. It is how the app matches a feed row to a Shopify product. Keep it the same across feed updates.",
    example: "WS-1001",
    required: true,
  },
  {
    name: "name",
    alias: "title",
    meaning: "The product title shown in Shopify.",
    example: "Round Titanium",
    required: true,
  },
  {
    name: "price",
    alias: "source_price",
    meaning: "Your source price, as a plain number with no currency symbol. The markup on the Pricing section is added to this to get the Shopify price.",
    example: "10",
    required: true,
  },
  {
    name: "stock",
    alias: "quantity, qty",
    meaning: "Units available. Leave blank for 0. Negative numbers are sent to Shopify as 0.",
    example: "4",
    required: false,
  },
  {
    name: "images",
    alias: "image",
    meaning: "Full web addresses of product photos, starting with https://. In CSV, separate several with |. Entries that don't start with http:// or https:// are ignored.",
    example: "https://example.com/1.jpg|https://example.com/2.jpg",
    required: false,
  },
  {
    name: "description",
    alias: null,
    meaning: "Product description. Plain text is best. It appears above the specs in Shopify.",
    example: "Lightweight round frame",
    required: false,
  },
  {
    name: "specs",
    alias: null,
    meaning: "Product details as pairs. In CSV, write Key: value | Key: value. In JSON, use an object.",
    example: "Material: Titanium | Width: 140mm",
    required: false,
  },
];

const FEED_CSV_EXAMPLE = `sku,name,price,stock,images,specs
WS-1001,Round Titanium,10,4,https://example.com/1.jpg|https://example.com/2.jpg,Material: Titanium | Width: 140mm
WS-1002,Square Acetate,12.5,0,https://example.com/3.jpg,Material: Acetate`;

const SUBHEADING = { margin: "8px 0 0", fontSize: 14, fontWeight: 600 };

export const loader = async ({ request }) => {
  const { admin } = await authenticate.admin(request);
  const settings = await getSettings();

  let locations = [];
  let locationError = null;
  try {
    const response = await admin.graphql(`#graphql
      query inventoryLocations {
        locations(first: 50) {
          nodes { id name isActive }
        }
      }`);
    const json = await response.json();
    if (json.errors?.length) throw new Error(json.errors.map((e) => e.message).join("; "));
    locations = (json.data?.locations?.nodes ?? []).filter((loc) => loc.isActive);
  } catch (error) {
    locationError = `Could not load locations: ${error.message}`;
  }

  return { settings, locations, locationError };
};

export const action = async ({ request }) => {
  await authenticate.admin(request);
  const form = await request.formData();

  const markupPercent = Number(form.get("markupPercent"));
  const feedUrl = String(form.get("feedUrl") ?? "").trim();
  const locationId = String(form.get("locationId") ?? "").trim();
  const outOfStockAction = form.get("outOfStockAction") === "keep" ? "keep" : "draft";

  const errors = {};
  if (!Number.isFinite(markupPercent) || markupPercent < 0 || markupPercent > 1000) {
    errors.markupPercent = "Enter a markup between 0 and 1000.";
  }
  if (feedUrl && !/^https?:\/\//i.test(feedUrl)) {
    errors.feedUrl = "The feed URL must start with http:// or https://.";
  }
  if (Object.keys(errors).length) return { errors };

  await saveSettings({ markupPercent, feedUrl, locationId, outOfStockAction });
  return { saved: true };
};

export default function Settings() {
  const { settings, locations, locationError } = useLoaderData();
  const fetcher = useFetcher();
  const saving = fetcher.state !== "idle";

  const [markup, setMarkup] = useState(String(settings.markupPercent));
  const [feedUrl, setFeedUrl] = useState(settings.feedUrl);
  const [locationId, setLocationId] = useState(settings.locationId);
  const [outOfStockAction, setOutOfStockAction] = useState(settings.outOfStockAction);

  const errors = fetcher.data?.errors ?? {};
  const markupValue = Number(markup);
  const example = Number.isFinite(markupValue) ? calculatePrice(10, markupValue) : null;

  return (
    <s-page heading="Pricing & settings">
      <s-button
        slot="primary-action"
        variant="primary"
        {...(saving ? { loading: true } : {})}
        onClick={() =>
          fetcher.submit(
            { markupPercent: markup, feedUrl, locationId, outOfStockAction },
            { method: "POST" },
          )
        }
      >
        Save
      </s-button>

      {fetcher.data?.saved && (
        <s-banner tone="success">Settings saved.</s-banner>
      )}

      <s-section heading="Pricing">
        <s-stack direction="block" gap="base">
          <label>
            Markup on source price (%)
            <input
              type="number"
              min="0"
              step="0.01"
              value={markup}
              onChange={(e) => setMarkup(e.currentTarget.value)}
              style={{ display: "block", marginTop: 4, padding: 6, width: 160 }}
            />
          </label>
          {errors.markupPercent && <s-text tone="critical">{errors.markupPercent}</s-text>}
          <s-paragraph>
            Shopify price = source price × (1 + markup), rounded up to the next whole dollar.
            {example !== null && (
              <>
                {" "}Example: a $10.00 source price becomes <strong>${example}.00</strong>.
              </>
            )}
          </s-paragraph>
          <s-paragraph>
            Individual product prices can be locked on the Products page. Locked prices are
            never changed by sync.
          </s-paragraph>
        </s-stack>
      </s-section>

      <s-section heading="Feed source">
        <s-stack direction="block" gap="base">
          <s-paragraph>
            The feed is your supplier&apos;s product list. Each sync reads it and matches products by SKU.
            Products are created or updated in Shopify from the feed, and prices are calculated from
            the source price in the feed.
          </s-paragraph>

          <label>
            <strong>Feed URL</strong>
            <br />
            <span style={{ fontSize: 13, color: "#6d7175" }}>
              A public link that opens the file directly, with no login. It must start with https:// (or
              http://). It can point to a JSON file or a CSV file.
            </span>
            <input
              type="url"
              value={feedUrl}
              placeholder="https://example.com/wesee-feed.csv"
              onChange={(e) => setFeedUrl(e.currentTarget.value)}
              style={{ display: "block", marginTop: 6, padding: 6, width: "100%", maxWidth: 560 }}
            />
          </label>
          {errors.feedUrl && <s-text tone="critical">{errors.feedUrl}</s-text>}

          <h3 style={SUBHEADING}>What each field means</h3>
          <s-paragraph>
            Use these field names exactly as written. Field names are lowercase, except SKU, which
            also accepts uppercase. Alternative names are shown in brackets and work the same way.
          </s-paragraph>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
              <thead>
                <tr style={{ textAlign: "left", borderBottom: "1px solid #c9cccf" }}>
                  <th style={{ padding: 8 }}>Field</th>
                  <th style={{ padding: 8 }}>What it is</th>
                  <th style={{ padding: 8 }}>Example</th>
                  <th style={{ padding: 8 }}>Required</th>
                </tr>
              </thead>
              <tbody>
                {FEED_FIELDS.map((field) => (
                  <tr key={field.name} style={{ borderTop: "1px solid #e1e3e5", verticalAlign: "top" }}>
                    <td style={{ padding: 8, fontFamily: "monospace", whiteSpace: "nowrap" }}>
                      {field.name}
                      {field.alias && (
                        <div style={{ fontSize: 12, color: "#6d7175" }}>[{field.alias}]</div>
                      )}
                    </td>
                    <td style={{ padding: 8 }}>{field.meaning}</td>
                    <td style={{ padding: 8, fontFamily: "monospace", fontSize: 13 }}>{field.example}</td>
                    <td style={{ padding: 8, whiteSpace: "nowrap" }}>{field.required ? "Yes" : "No"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3 style={SUBHEADING}>Accepted formats</h3>
          <s-paragraph>
            <strong>CSV:</strong> the first line is a header row with the field names. Each product is
            one line. If a value contains a comma, wrap it in double quotes. Several images go in one
            cell separated by |. Specs go in one cell as Key: value | Key: value.
          </s-paragraph>
          <s-paragraph>
            <strong>JSON:</strong> an array of products, where each product is an object using the same
            field names as keys. Specs can be an object, for example {"{ \"Material\": \"Titanium\" }"}.
          </s-paragraph>
          <pre style={{ margin: 0, padding: 12, background: "#f6f6f7", borderRadius: 8, fontSize: 13, overflowX: "auto" }}>
            {FEED_CSV_EXAMPLE}
          </pre>

          <h3 style={SUBHEADING}>What sync does with the feed</h3>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14, lineHeight: 1.6 }}>
            <li>A row with no SKU, no name, or no valid price is rejected. The row number and reason are written to Sync &amp; logs. The other rows still sync.</li>
            <li>If the same SKU appears twice, the first one is used and the second is rejected.</li>
            <li>A product already in Shopify with the same SKU is updated, never duplicated.</li>
            <li>Products that disappear from the feed are flagged in the logs. They are never deleted.</li>
            <li>Products added from the Wesee catalog are only created in Shopify when they are also in this feed.</li>
          </ul>
          <s-paragraph>
            After you change the URL, click Save, then run a sync from Sync &amp; logs to check the result.
          </s-paragraph>
        </s-stack>
      </s-section>

      <s-section heading="Inventory">
        <s-stack direction="block" gap="base">
          {locationError && <s-banner tone="critical">{locationError}</s-banner>}
          <label>
            Inventory location
            <select
              value={locationId}
              onChange={(e) => setLocationId(e.currentTarget.value)}
              style={{ display: "block", marginTop: 4, padding: 6, minWidth: 320 }}
            >
              <option value="">Select a location…</option>
              {locations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            When an active product reaches zero stock
            <select
              value={outOfStockAction}
              onChange={(e) => setOutOfStockAction(e.currentTarget.value)}
              style={{ display: "block", marginTop: 4, padding: 6, minWidth: 320 }}
            >
              <option value="draft">Move it back to draft</option>
              <option value="keep">Keep it published</option>
            </select>
          </label>
          <s-paragraph>
            Negative source stock is always synced as 0. New products are always created as drafts.
          </s-paragraph>
        </s-stack>
      </s-section>
    </s-page>
  );
}
