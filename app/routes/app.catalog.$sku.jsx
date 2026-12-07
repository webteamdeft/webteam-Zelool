import { useState } from "react";
import { Link, useFetcher, useLoaderData, useNavigation } from "react-router";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { getProductBySku, WeseeError } from "../lib/wesee.server";
import { addFrameFromWesee } from "../lib/frame-import.server";
import { formatProductDetail } from "../lib/wesee-format.js";

export const loader = async ({ request, params }) => {
  await authenticate.admin(request);
  const sku = String(params.sku ?? "").trim();

  try {
    const product = await getProductBySku(sku);
    const inProducts = Boolean(await prisma.frame.findUnique({ where: { sku }, select: { id: true } }));
    return { sku, detail: formatProductDetail(product, new Date()), error: null, inProducts };
  } catch (error) {
    const message = error instanceof WeseeError ? error.message : "Unexpected error while loading the product.";
    const notFound = error instanceof WeseeError && error.code === "NOT_FOUND";
    return { sku, detail: null, error: message, notFound, inProducts: false };
  }
};

// Adds this SKU to the Products list so it can be searched and published.
export const action = async ({ request, params }) => {
  await authenticate.admin(request);
  const sku = String(params.sku ?? "").trim();
  try {
    const { status } = await addFrameFromWesee(sku);
    return { added: status === "added", inProducts: true, actionError: null };
  } catch (error) {
    const message = error instanceof WeseeError ? error.message : "Could not add this product to Products.";
    return { added: false, inProducts: false, actionError: message };
  }
};

const STOCK_TONE = {
  success: { background: "#e3f1df", color: "#1d5e1c" },
  critical: { background: "#fbeae5", color: "#8e1f0b" },
  neutral: { background: "#f1f2f3", color: "#4a4a4a" },
};

export default function CatalogDetail() {
  const { sku, detail, error, notFound, inProducts: inProductsFromLoader } = useLoaderData();
  const navigation = useNavigation();
  const loading = navigation.state !== "idle";
  const [activeImage, setActiveImage] = useState(0);
  const fetcher = useFetcher();
  const adding = fetcher.state !== "idle";
  const inProducts = fetcher.data?.inProducts ?? inProductsFromLoader;

  return (
    <s-page heading={detail ? detail.title : `Product ${sku}`}>
      <s-button slot="primary-action" href="/app/catalog" variant="tertiary">
        Back to catalog
      </s-button>

      {loading && <s-paragraph>Loading product…</s-paragraph>}

      {!loading && error && (
        <s-banner tone={notFound ? "warning" : "critical"}>
          {notFound ? `Product not found: ${sku}` : `Could not load product: ${error}`}
        </s-banner>
      )}

      {!loading && detail && (
        <>
          <s-section heading="Images">
            {detail.images.length === 0 ? (
              <s-paragraph>No images.</s-paragraph>
            ) : (
              <div style={{ display: "grid", gap: 12 }}>
                <div
                  style={{
                    height: 360,
                    background: "#f6f6f7",
                    borderRadius: 12,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <img
                    src={detail.images[Math.min(activeImage, detail.images.length - 1)]}
                    alt={detail.title}
                    style={{ maxHeight: "100%", maxWidth: "100%" }}
                  />
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {detail.images.map((url, index) => (
                    <button
                      key={url}
                      type="button"
                      onClick={() => setActiveImage(index)}
                      aria-label={`Show image ${index + 1}`}
                      style={{
                        padding: 0,
                        border: index === activeImage ? "2px solid #005bd3" : "1px solid #e1e3e5",
                        borderRadius: 8,
                        background: "#fff",
                        width: 72,
                        height: 72,
                        overflow: "hidden",
                        cursor: "pointer",
                      }}
                    >
                      <img src={url} alt="" loading="lazy" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </s-section>

          <s-section heading="Price and stock">
            <div style={{ display: "flex", gap: 24, alignItems: "center", flexWrap: "wrap" }}>
              <div>
                {detail.salePrice !== null ? (
                  <>
                    <strong style={{ fontSize: 20 }}>{detail.salePrice}</strong>{" "}
                    <s style={{ color: "#8c9196" }}>{detail.price}</s>
                  </>
                ) : (
                  <strong style={{ fontSize: 20 }}>{detail.price}</strong>
                )}
              </div>
              <span
                style={{
                  ...STOCK_TONE[detail.stock.tone],
                  borderRadius: 999,
                  padding: "4px 10px",
                  fontSize: 13,
                }}
              >
                {detail.stock.label}
              </span>
            </div>
          </s-section>

          <s-section heading="Products list">
            <s-stack direction="block" gap="base">
              {fetcher.data?.actionError && <s-banner tone="critical">{fetcher.data.actionError}</s-banner>}
              {fetcher.data?.added && (
                <s-banner tone="success">Added to Products. You can now search for this SKU there.</s-banner>
              )}
              {inProducts ? (
                <s-paragraph>
                  This SKU is on the Products page.{" "}
                  <Link to={`/app/products?q=${encodeURIComponent(sku)}`}>Find it on Products</Link>
                </s-paragraph>
              ) : (
                <>
                  <s-paragraph>
                    Add this product to the Products list so you can search for its SKU there and publish
                    it. Adding it does not change anything in Shopify.
                  </s-paragraph>
                  <fetcher.Form method="post">
                    <button type="submit" disabled={adding}>
                      {adding ? "Adding…" : "Add to Products"}
                    </button>
                  </fetcher.Form>
                </>
              )}
            </s-stack>
          </s-section>

          {detail.sections.map((section) => (
            <s-section key={section.title} heading={section.title}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
                <tbody>
                  {section.rows.map((row) => (
                    <tr key={row.label} style={{ borderTop: "1px solid #f1f2f3" }}>
                      <th style={{ textAlign: "left", padding: "8px 12px 8px 0", width: "35%", color: "#6d7175", fontWeight: 500 }}>
                        {row.label}
                      </th>
                      <td style={{ padding: 8, wordBreak: "break-word" }}>{row.value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </s-section>
          ))}
        </>
      )}
    </s-page>
  );
}
