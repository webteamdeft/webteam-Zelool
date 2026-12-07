import { Form, Link, useLoaderData, useNavigation } from "react-router";
import { authenticate } from "../shopify.server";
import { getProducts, parseListParams, WeseeError } from "../lib/wesee.server";
import { FILTERS, FILTER_OPTIONS } from "../lib/wesee-filters.js";
import { formatProductCard } from "../lib/wesee-format.js";

const FILTER_LABELS = {
  material: "Material",
  shape: "Shape",
  frame_type: "Frame type",
  genders: "Genders",
  color: "Color",
};

function describe(error) {
  return error instanceof WeseeError ? error.message : "Unexpected error while loading products.";
}

export const loader = async ({ request }) => {
  await authenticate.admin(request);
  const url = new URL(request.url);
  const { page, perPage, filters } = parseListParams(url.searchParams);

  let list = null;
  let error = null;
  try {
    list = await getProducts({ page, perPage, filters });
  } catch (err) {
    error = describe(err);
  }

  const now = new Date();
  const lastPage = list?.lastPage ?? 1;
  const pageHref = (target) => {
    const params = new URLSearchParams(url.searchParams);
    params.set("page", String(target));
    return `?${params.toString()}`;
  };

  return {
    total: list?.total ?? 0,
    page,
    lastPage,
    cards: list ? list.items.map((item) => formatProductCard(item, now)) : [],
    error,
    filters,
    prevHref: list && page > 1 ? pageHref(page - 1) : null,
    nextHref: list && page < lastPage ? pageHref(page + 1) : null,
  };
};

function StockBadge({ stock }) {
  const colors = {
    success: { background: "#e3f1df", color: "#1d5e1c" },
    critical: { background: "#fbeae5", color: "#8e1f0b" },
    neutral: { background: "#f1f2f3", color: "#4a4a4a" },
  };
  return (
    <span style={{ ...colors[stock.tone], borderRadius: 999, padding: "2px 8px", fontSize: 12 }}>
      {stock.label}
    </span>
  );
}

export default function CatalogPage() {
  const { total, page, lastPage, cards, error, filters, prevHref, nextHref } = useLoaderData();
  const navigation = useNavigation();
  const loading = navigation.state !== "idle";

  return (
    <s-page heading={`${total} Products`}>
      <s-section heading="Filters">
        <Form
          key={JSON.stringify(filters)}
          method="get"
          style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "flex-end" }}
        >
          {FILTERS.map((field) => (
            <label key={field} style={{ fontSize: 13 }}>
              {FILTER_LABELS[field]}
              <br />
              <select
                name={field}
                defaultValue={filters[field] ?? ""}
                style={{ padding: 6, minWidth: 160 }}
              >
                <option value="">All</option>
                {FILTER_OPTIONS[field].map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <button type="submit" disabled={loading}>
            Apply
          </button>
          <Link to="/app/catalog">Clear filters</Link>
        </Form>
      </s-section>

      {error && (
        <s-banner tone="critical">Could not load products: {error}</s-banner>
      )}

      {loading && <s-paragraph>Loading products…</s-paragraph>}

      {!loading && !error && (
        <>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
              gap: 16,
              marginTop: 16,
            }}
          >
            {cards.map((card) => (
              <Link
                key={card.sku}
                to={`/app/catalog/${encodeURIComponent(card.sku)}`}
                style={{
                  display: "block",
                  textDecoration: "none",
                  color: "inherit",
                  border: "1px solid #e1e3e5",
                  borderRadius: 12,
                  overflow: "hidden",
                  background: "#fff",
                }}
              >
                <div
                  style={{
                    height: 180,
                    background: "#f6f6f7",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  {card.image ? (
                    <img src={card.image} alt={card.name} loading="lazy" style={{ maxHeight: "100%", maxWidth: "100%" }} />
                  ) : (
                    <span style={{ color: "#8c9196" }}>No image</span>
                  )}
                </div>
                <div style={{ padding: 12, display: "grid", gap: 6 }}>
                  <div style={{ fontWeight: 600 }}>{card.name}</div>
                  <div style={{ fontFamily: "monospace", fontSize: 12, color: "#6d7175" }}>{card.sku}</div>
                  <div>
                    {card.salePrice !== null ? (
                      <>
                        <span style={{ fontWeight: 600 }}>{card.salePrice}</span>{" "}
                        <s style={{ color: "#8c9196" }}>{card.price}</s>
                      </>
                    ) : (
                      <span style={{ fontWeight: 600 }}>{card.price}</span>
                    )}
                  </div>
                  <div>
                    <StockBadge stock={card.stock} />
                  </div>
                </div>
              </Link>
            ))}
          </div>

          {cards.length === 0 && <s-paragraph>No products match these filters.</s-paragraph>}

          <div style={{ display: "flex", gap: 16, alignItems: "center", marginTop: 20 }}>
            {prevHref ? <Link to={prevHref}>← Previous</Link> : <span style={{ color: "#8c9196" }}>← Previous</span>}
            <span>
              Page {page} of {lastPage}
            </span>
            {nextHref ? <Link to={nextHref}>Next →</Link> : <span style={{ color: "#8c9196" }}>Next →</span>}
          </div>
        </>
      )}
    </s-page>
  );
}
