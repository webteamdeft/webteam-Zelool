import { useEffect, useMemo, useState } from "react";
import { Form, Link, useActionData, useFetcher, useLoaderData, useNavigation } from "react-router";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { pushVariantPrice } from "../lib/sync.server";
import { publishFrames } from "../lib/publish.server";
import { addFrameFromWesee, fillFrameDetails } from "../lib/frame-import.server";
import { getProductBySku } from "../lib/wesee.server";
import {
  MAX_PUBLISH_PER_REQUEST,
  parseSkuSelection,
  STATUS_FILTERS,
  statusLabel,
} from "../lib/publish.js";
import { firstImage } from "../lib/wesee-format.js";

const PAGE_SIZE = 50;
const FILL_DETAILS_PER_RUN = 100;

// SKUs that are not on the Products list yet are looked up in Wesee and added first, so a pasted
// SKU shows up in search. A SKU Wesee doesn't know is left out here; publishing reports it.
async function addMissingFromWesee(skus) {
  const existing = await prisma.frame.findMany({ where: { sku: { in: skus } }, select: { sku: true } });
  const known = new Set(existing.map((f) => f.sku));
  const missing = skus.filter((sku) => !known.has(sku));

  for (let i = 0; i < missing.length; i += 5) {
    await Promise.allSettled(missing.slice(i, i + 5).map((sku) => addFrameFromWesee(sku)));
  }
}

export const loader = async ({ request }) => {
  await authenticate.admin(request);
  const url = new URL(request.url);
  const q = url.searchParams.get("q")?.trim() ?? "";
  const statusParam = url.searchParams.get("status");
  const statusKey = statusParam && statusParam in STATUS_FILTERS ? statusParam : "all";
  const requestedPage = Math.max(1, Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1);

  const where = {};
  // Case-insensitive search (Postgres `contains` is case-sensitive by default)
  if (q) {
    where.OR = [
      { sku: { contains: q, mode: "insensitive" } },
      { name: { contains: q, mode: "insensitive" } },
    ];
  }
  if (STATUS_FILTERS[statusKey]) where.shopifyStatus = STATUS_FILTERS[statusKey];

  const [total, all, draft, published, notSynced, missingDetails] = await Promise.all([
    prisma.frame.count({ where }),
    prisma.frame.count(),
    prisma.frame.count({ where: { shopifyStatus: "DRAFT" } }),
    prisma.frame.count({ where: { shopifyStatus: "ACTIVE" } }),
    prisma.frame.count({ where: { shopifyProductId: null } }),
    prisma.frame.count({ where: { detailsFetchedAt: null } }),
  ]);

  // Nothing in the local list matched a typed SKU: check the Wesee catalog, so the user can add it.
  let weseeMatch = null;
  if (q && total === 0) {
    try {
      const product = await getProductBySku(q);
      weseeMatch = {
        sku: String(product.sku),
        name: String(product.name ?? ""),
        price: product.price ?? null,
        inStock: Number(product.inventory) > 0,
      };
    } catch {
      // Not in Wesee (or Wesee unavailable): the normal "no products" message applies.
    }
  }

  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(requestedPage, lastPage);
  const pageFrames = await prisma.frame.findMany({
    where,
    orderBy: [{ sku: "asc" }],
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
  });

  const hrefFor = (overrides) => {
    const params = new URLSearchParams();
    const merged = { q, status: statusKey, page: String(page), ...overrides };
    for (const [key, value] of Object.entries(merged)) {
      if (value && !(key === "status" && value === "all") && !(key === "page" && value === "1")) {
        params.set(key, value);
      }
    }
    const qs = params.toString();
    return qs ? `?${qs}` : "?";
  };

  return {
    frames: pageFrames.map((f) => ({
      id: f.id,
      sku: f.sku,
      name: f.name,
      image: firstImage(f.images),
      weseeId: f.weseeId,
      // What Shopify gets: the sheet value when filled in, otherwise Wesee's.
      material: f.feedMaterial || f.material,
      frameSize: f.feedFrameSize || f.frameSize,
      frameSpec: f.feedFrameSpec || f.frameSpec,
      sourcePrice: f.sourcePrice,
      price: f.price,
      priceLocked: f.priceLocked,
      stock: f.stock,
      shopifyStatus: f.shopifyStatus,
      shopifyProductId: f.shopifyProductId,
      inSource: f.inSource,
      lastError: f.lastError,
      updatedAt: f.updatedAt.toISOString(),
    })),
    q,
    statusKey,
    page,
    lastPage,
    total,
    counts: { all, draft, published, notSynced },
    tabs: [
      { key: "all", label: "All", href: hrefFor({ status: "all", page: "1" }) },
      { key: "draft", label: "Draft", href: hrefFor({ status: "draft", page: "1" }) },
      { key: "published", label: "Published", href: hrefFor({ status: "published", page: "1" }) },
    ],
    prevHref: page > 1 ? hrefFor({ page: String(page - 1) }) : null,
    nextHref: page < lastPage ? hrefFor({ page: String(page + 1) }) : null,
    maxPublish: MAX_PUBLISH_PER_REQUEST,
    weseeMatch,
    missingDetails,
  };
};

export const action = async ({ request }) => {
  const { admin } = await authenticate.admin(request);
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "save");

  if (intent === "publish") {
    const skus = parseSkuSelection(form.getAll("skus"), String(form.get("skuText") ?? ""));
    if (skus.length === 0) {
      return { publishError: "Select at least one product, or paste SKUs to publish." };
    }
    if (skus.length > MAX_PUBLISH_PER_REQUEST) {
      return { publishError: `Publish at most ${MAX_PUBLISH_PER_REQUEST} products at a time.` };
    }
    try {
      await addMissingFromWesee(skus);
      return { publishResults: await publishFrames({ admin, skus }) };
    } catch (error) {
      return { publishError: error.message };
    }
  }

  if (intent === "add-from-wesee") {
    const sku = String(form.get("sku") ?? "").trim();
    try {
      const { status } = await addFrameFromWesee(sku);
      return { addedSku: sku, alreadyListed: status === "exists" };
    } catch (error) {
      return { addError: error.message };
    }
  }

  if (intent === "fill-details") {
    try {
      return { fillResult: await fillFrameDetails({ limit: FILL_DETAILS_PER_RUN }) };
    } catch (error) {
      return { fillResult: { filled: 0, notFound: 0, remaining: null, error: error.message } };
    }
  }

  // intent "save": price and lock for one product
  const id = String(form.get("id") ?? "");
  const frame = await prisma.frame.findUnique({ where: { id } });
  if (!frame) return { error: "Product not found.", id };

  const price = Math.round(Number(form.get("price")) * 100) / 100;
  if (!Number.isFinite(price) || price < 0) {
    return { error: "Price must be a number of 0 or more.", id };
  }
  const priceLocked = form.get("priceLocked") === "true";
  const priceChanged = Math.abs(price - frame.price) > 0.001;

  try {
    // Push to Shopify first, so local data never claims a price Shopify doesn't have.
    if (priceChanged && frame.shopifyProductId) {
      await pushVariantPrice(admin, frame, price);
    }
    await prisma.frame.update({ where: { id }, data: { price, priceLocked } });
    return { saved: true, id };
  } catch (error) {
    return { error: `Could not update Shopify: ${error.message}`, id };
  }
};

function StatusBadge({ shopifyStatus }) {
  const { label, tone } = statusLabel(shopifyStatus);
  const colors = {
    success: { background: "#e3f1df", color: "#1d5e1c" },
    warning: { background: "#fff4d5", color: "#8a6116" },
    neutral: { background: "#f1f2f3", color: "#4a4a4a" },
  };
  return (
    <span style={{ ...colors[tone], borderRadius: 999, padding: "2px 8px", fontSize: 12, whiteSpace: "nowrap" }}>
      {label}
    </span>
  );
}

function ProductRow({ frame, selected, onToggle }) {
  const fetcher = useFetcher();
  const [price, setPrice] = useState(String(frame.price));
  const [locked, setLocked] = useState(frame.priceLocked);
  const saving = fetcher.state !== "idle";
  const result = fetcher.data?.id === frame.id ? fetcher.data : null;
  const synced = Boolean(frame.shopifyProductId);

  return (
    <tr style={{ borderTop: "1px solid #e1e3e5", verticalAlign: "top" }}>
      <td style={{ padding: 8, textAlign: "center" }}>
        <input
          type="checkbox"
          name="skus"
          value={frame.sku}
          checked={selected}
          disabled={!synced}
          onChange={() => onToggle(frame.sku)}
          aria-label={`Select ${frame.sku}`}
          title={synced ? "" : "Run a sync before publishing this product"}
        />
      </td>
      <td style={{ padding: 8 }}>
        {frame.image ? (
          <img
            src={frame.image}
            alt=""
            loading="lazy"
            width={40}
            height={40}
            style={{ objectFit: "contain", borderRadius: 4, background: "#f6f6f7", display: "block" }}
          />
        ) : (
          "-"
        )}
      </td>
      <td style={{ padding: 8 }}>{frame.weseeId ?? "-"}</td>
      <td style={{ padding: 8, fontFamily: "monospace" }}>{frame.sku}</td>
      <td style={{ padding: 8 }}>
        {frame.name}
        {frame.lastError && (
          <div style={{ color: "#8e1f0b", fontSize: 12, marginTop: 4 }}>{frame.lastError}</div>
        )}
        {!frame.inSource && (
          <div style={{ color: "#8a6116", fontSize: 12, marginTop: 4 }}>Not in latest feed</div>
        )}
      </td>
      <td style={{ padding: 8 }}>{frame.material ?? "-"}</td>
      <td style={{ padding: 8, whiteSpace: "nowrap" }}>{frame.frameSize ?? "-"}</td>
      <td style={{ padding: 8 }}>{frame.frameSpec ?? "-"}</td>
      <td style={{ padding: 8 }}>${frame.sourcePrice.toFixed(2)}</td>
      <td style={{ padding: 8 }}>
        <input
          type="number"
          min="0"
          step="1"
          value={price}
          onChange={(e) => setPrice(e.currentTarget.value)}
          style={{ width: 90, padding: 4 }}
        />
      </td>
      <td style={{ padding: 8, textAlign: "center" }}>
        <input
          type="checkbox"
          checked={locked}
          onChange={(e) => setLocked(e.currentTarget.checked)}
          aria-label={`Lock price for ${frame.sku}`}
        />
      </td>
      <td style={{ padding: 8 }}>{frame.stock}</td>
      <td style={{ padding: 8 }}>
        <StatusBadge shopifyStatus={frame.shopifyStatus} />
      </td>
      <td style={{ padding: 8 }}>
        <button
          type="button"
          disabled={saving}
          onClick={() =>
            fetcher.submit(
              { intent: "save", id: frame.id, price, priceLocked: String(locked) },
              { method: "POST" },
            )
          }
        >
          {saving ? "Saving…" : "Save"}
        </button>
        {result?.saved && <div style={{ color: "#108043", fontSize: 12 }}>Saved</div>}
        {result?.error && <div style={{ color: "#8e1f0b", fontSize: 12 }}>{result.error}</div>}
      </td>
    </tr>
  );
}

function PublishResults({ results, error }) {
  if (error) return <s-banner tone="critical">{error}</s-banner>;
  if (!results) return null;

  const ok = results.filter((r) => r.ok);
  const failed = results.filter((r) => !r.ok);
  const warnings = ok.filter((r) => r.warning);

  return (
    <s-section heading="Publish result">
      <s-stack direction="block" gap="base">
        <s-banner tone={failed.length ? "warning" : "success"}>
          Published {ok.length} of {results.length} product(s).
          {failed.length ? ` ${failed.length} failed.` : ""}
        </s-banner>
        {failed.length > 0 && (
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
            {failed.map((r) => (
              <li key={r.sku}>
                <span style={{ fontFamily: "monospace" }}>{r.sku}</span>: {r.error}
              </li>
            ))}
          </ul>
        )}
        {warnings.length > 0 && (
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: "#6d7175" }}>
            {warnings.map((r) => (
              <li key={r.sku}>
                <span style={{ fontFamily: "monospace" }}>{r.sku}</span>: {r.warning}
              </li>
            ))}
          </ul>
        )}
      </s-stack>
    </s-section>
  );
}

export default function Products() {
  const {
    frames, q, statusKey, page, lastPage, total, counts, tabs, prevHref, nextHref, maxPublish, weseeMatch,
    missingDetails,
  } = useLoaderData();
  const actionData = useActionData();
  const navigation = useNavigation();
  const busy = navigation.state !== "idle";
  const addFetcher = useFetcher();
  const adding = addFetcher.state !== "idle";
  const fillFetcher = useFetcher();
  const filling = fillFetcher.state !== "idle";
  const fillResult = fillFetcher.data?.fillResult;

  const [selected, setSelected] = useState(() => new Set());
  const [skuText, setSkuText] = useState("");

  // After a publish attempt, clear the selection so the same SKUs aren't sent again by accident.
  useEffect(() => {
    if (actionData?.publishResults || actionData?.publishError) {
      setSelected(new Set());
      setSkuText("");
    }
  }, [actionData]);

  const selectableOnPage = useMemo(
    () => frames.filter((f) => f.shopifyProductId).map((f) => f.sku),
    [frames],
  );
  const allOnPageSelected =
    selectableOnPage.length > 0 && selectableOnPage.every((sku) => selected.has(sku));

  const toggle = (sku) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(sku)) next.delete(sku);
      else next.add(sku);
      return next;
    });

  const toggleAllOnPage = () =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (allOnPageSelected) selectableOnPage.forEach((sku) => next.delete(sku));
      else selectableOnPage.forEach((sku) => next.add(sku));
      return next;
    });

  const pastedCount = parseSkuSelection(skuText).length;
  const publishCount = new Set([...selected, ...parseSkuSelection(skuText)]).size;

  return (
    <s-page heading="Products">
      <s-section heading="Publishing">
        <s-stack direction="block" gap="base">
          <s-paragraph>
            Frames start as Draft. Tick the products you want to sell, or paste SKUs below, then
            publish. Only those products are made Active and added to the Online Store. Everything
            else stays Draft.
          </s-paragraph>
          <s-paragraph>
            Published: {counts.published} · Draft: {counts.draft} · Not in Shopify yet: {counts.notSynced} · Total: {counts.all}
          </s-paragraph>
        </s-stack>
      </s-section>

      <PublishResults results={actionData?.publishResults} error={actionData?.publishError} />

      <Form method="post">
        <input type="hidden" name="intent" value="publish" />

        <s-section heading={`Products (${total})`}>
          <s-stack direction="block" gap="base">
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              {tabs.map((tab) => (
                <Link
                  key={tab.key}
                  to={tab.href}
                  style={{
                    padding: "6px 12px",
                    borderRadius: 8,
                    textDecoration: "none",
                    background: statusKey === tab.key ? "#e4e5e7" : "transparent",
                    fontWeight: statusKey === tab.key ? 600 : 400,
                  }}
                >
                  {tab.label} ({tab.key === "all" ? counts.all : tab.key === "draft" ? counts.draft : counts.published})
                </Link>
              ))}
            </div>

            <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
              <Form method="get" style={{ display: "flex", gap: 8 }}>
                <input type="hidden" name="status" value={statusKey} />
                <input name="q" defaultValue={q} placeholder="Search by SKU or name" style={{ padding: 6, minWidth: 260 }} />
                <button type="submit">Search</button>
              </Form>
            </div>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-start" }}>
              <label style={{ fontSize: 13, flex: "1 1 320px" }}>
                Or paste SKUs to publish (comma, space or new line separated)
                <textarea
                  name="skuText"
                  rows={2}
                  value={skuText}
                  onChange={(e) => setSkuText(e.currentTarget.value)}
                  placeholder="WS-1001, WS-1002"
                  style={{ display: "block", width: "100%", padding: 6, fontFamily: "monospace" }}
                />
              </label>
              <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingTop: 18 }}>
                <button type="submit" disabled={busy || publishCount === 0}>
                  {busy ? "Publishing…" : `Publish ${publishCount} selected`}
                </button>
                <span style={{ fontSize: 12, color: "#6d7175" }}>
                  {selected.size} ticked{pastedCount ? `, ${pastedCount} pasted` : ""} · max {maxPublish} per run
                </span>
              </div>
            </div>

            {(missingDetails > 0 || fillResult) && (
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center", fontSize: 13 }}>
                {missingDetails > 0 && (
                  <button
                    type="button"
                    disabled={filling}
                    onClick={() => fillFetcher.submit({ intent: "fill-details" }, { method: "POST" })}
                  >
                    {filling ? "Fetching from Wesee…" : `Fill in details from Wesee (${missingDetails})`}
                  </button>
                )}
                {missingDetails > 0 && !fillResult && (
                  <span style={{ color: "#6d7175" }}>
                    Adds image, ID, material, size and spec. Nothing changes in Shopify.
                  </span>
                )}
                {fillResult && (
                  <span style={{ color: fillResult.error ? "#8e1f0b" : "#108043" }}>
                    Filled {fillResult.filled}, not in Wesee {fillResult.notFound}
                    {fillResult.remaining === null ? "" : `, ${fillResult.remaining} still to do`}.
                    {fillResult.error ? ` Stopped: ${fillResult.error}` : ""}
                  </span>
                )}
              </div>
            )}

            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
                <thead>
                  <tr style={{ textAlign: "left" }}>
                    <th style={{ padding: 8, textAlign: "center" }}>
                      <input
                        type="checkbox"
                        checked={allOnPageSelected}
                        disabled={selectableOnPage.length === 0}
                        onChange={toggleAllOnPage}
                        aria-label="Select all on this page"
                      />
                    </th>
                    <th style={{ padding: 8 }}>Image</th>
                    <th style={{ padding: 8 }}>ID</th>
                    <th style={{ padding: 8 }}>SKU</th>
                    <th style={{ padding: 8 }}>Name</th>
                    <th style={{ padding: 8 }}>Material</th>
                    <th style={{ padding: 8 }}>Size</th>
                    <th style={{ padding: 8 }}>Spec</th>
                    <th style={{ padding: 8 }}>Source</th>
                    <th style={{ padding: 8 }}>Price</th>
                    <th style={{ padding: 8, textAlign: "center" }}>Locked</th>
                    <th style={{ padding: 8 }}>Stock</th>
                    <th style={{ padding: 8 }}>Status</th>
                    <th style={{ padding: 8 }}></th>
                  </tr>
                </thead>
                <tbody>
                  {frames.map((frame) => (
                    <ProductRow
                      key={`${frame.id}-${frame.updatedAt}`}
                      frame={frame}
                      selected={selected.has(frame.sku)}
                      onToggle={toggle}
                    />
                  ))}
                </tbody>
              </table>
              {addFetcher.data?.addError && <s-banner tone="critical">{addFetcher.data.addError}</s-banner>}
              {addFetcher.data?.addedSku && (
                <s-banner tone="success">
                  {addFetcher.data.alreadyListed ? "Already on the Products list: " : "Added to Products: "}
                  {addFetcher.data.addedSku}
                </s-banner>
              )}
              {frames.length === 0 &&
                (weseeMatch ? (
                  <div style={{ display: "grid", gap: 8, padding: 12, background: "#f6f6f7", borderRadius: 8 }}>
                    <s-paragraph>
                      <span style={{ fontFamily: "monospace" }}>{weseeMatch.sku}</span> is in the Wesee catalog
                      {weseeMatch.name ? ` (${weseeMatch.name})` : ""} but not on the Products list yet.
                    </s-paragraph>
                    <div>
                      <button
                        type="button"
                        disabled={adding}
                        onClick={() =>
                          addFetcher.submit({ intent: "add-from-wesee", sku: weseeMatch.sku }, { method: "POST" })
                        }
                      >
                        {adding ? "Adding…" : "Add to Products"}
                      </button>
                    </div>
                  </div>
                ) : (
                  <s-paragraph>No products match. Run a sync from Sync & logs, or change the filter.</s-paragraph>
                ))}
            </div>

            <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
              {prevHref ? <Link to={prevHref}>← Previous</Link> : <span style={{ color: "#8c9196" }}>← Previous</span>}
              <span>
                Page {page} of {lastPage}
              </span>
              {nextHref ? <Link to={nextHref}>Next →</Link> : <span style={{ color: "#8c9196" }}>Next →</span>}
            </div>
          </s-stack>
        </s-section>
      </Form>
    </s-page>
  );
}
