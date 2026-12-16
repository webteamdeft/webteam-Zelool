import prisma from "../db.server";
import { calculatePrice, formatMoney } from "./pricing.js";
import { isMissingProductError, normalizeStock, resolveStatus } from "./inventory.js";
import { parseFeed, contentHash } from "./feed.js";
import { getSettings } from "./settings.server.js";
import { getProductBySku } from "./wesee.server.js";
import { planFill } from "./wesee-format.js";
import {
  DETAIL_METAFIELDS,
  DETAIL_NAMESPACE,
  DETAIL_TYPE,
  buildMetafields,
  needsWesee,
  resolveDetails,
  resolveSource,
  resolveName,
} from "./frame-details.js";

const CREATE_METAFIELD_DEFINITION = `#graphql
  mutation createFrameDetailDefinition($definition: MetafieldDefinitionInput!) {
    metafieldDefinitionCreate(definition: $definition) {
      createdDefinition { id }
      userErrors { field message code }
    }
  }`;

// Makes Frame Material / Size / Spec show on every product page in Shopify admin (pinned
// metafields). Safe to run on every sync: an existing definition is reported as TAKEN and ignored.
// A failure here never stops the sync; the values are still saved on the products.
async function ensureDetailDefinitions(admin, log) {
  for (const { key, name } of DETAIL_METAFIELDS) {
    try {
      const response = await admin.graphql(CREATE_METAFIELD_DEFINITION, {
        variables: {
          definition: {
            namespace: DETAIL_NAMESPACE,
            key,
            name,
            type: DETAIL_TYPE,
            ownerType: "PRODUCT",
            pin: true,
          },
        },
      });
      const json = await response.json();
      const errors = [
        ...(json.errors ?? []),
        ...(json.data?.metafieldDefinitionCreate?.userErrors ?? []).filter((e) => e.code !== "TAKEN"),
      ];
      if (errors.length) {
        await log("warn", null, `Could not set up the "${name}" field in Shopify: ${errors.map((e) => e.message).join("; ")}`);
      } else if (json.data?.metafieldDefinitionCreate?.createdDefinition) {
        await log("info", null, `Added the "${name}" field to products in Shopify.`);
      }
    } catch (error) {
      await log("warn", null, `Could not set up the "${name}" field in Shopify: ${error.message}`);
    }
  }
}

// Wesee's Material / Size / Spec for a product, used when the sheet leaves a cell blank.
// Products already looked up use what is stored. Others are looked up once here; after the first
// Wesee outage in a run (run.weseeDown) no more lookups are tried, so a sync never waits on Wesee.
// Returns { details, name, save }: `name` is Wesee's product name when a lookup happened (else null),
// and `save` is what to store on the Frame (empty if nothing new).
//
// `needLive` is true when the sheet leaves price, stock or images blank: Wesee is then asked on
// every sync, so stock and price stay current. `product` is the live Wesee product, or null when
// it was not asked, is unknown to Wesee, or Wesee could not be reached.
async function weseeDetailsFor(frame, sku, run, log, needLive = false) {
  const saved = frame?.detailsFetchedAt
    ? { material: frame.material, frameSize: frame.frameSize, frameSpec: frame.frameSpec }
    : {};

  if (frame?.detailsFetchedAt && !needLive) {
    return { details: saved, name: null, product: null, save: {} };
  }
  if (run.weseeDown) return { details: saved, name: null, product: null, save: {} };

  let plan;
  let product = null;
  try {
    product = await getProductBySku(sku);
    plan = planFill({ product });
  } catch (error) {
    plan = planFill({ error: { code: error?.code, message: error?.message } });
  }

  if (plan.action === "stop") {
    run.weseeDown = true;
    await log(
      "warn",
      null,
      `Wesee could not be reached for this run (${plan.message}). Sheet values and the values saved from the last sync are used.`,
    );
    return { details: saved, name: null, product: null, save: {} };
  }
  if (plan.action === "stamp") {
    return { details: saved, name: null, product: null, save: { detailsFetchedAt: new Date() } };
  }

  // eslint-disable-next-line no-unused-vars
  const { images, ...details } = plan.data;
  return {
    details,
    name: product?.name ?? null,
    product,
    save: { ...details, detailsFetchedAt: new Date() },
  };
}

const STALE_RUN_MS = 60 * 60 * 1000; // a "running" run older than this is treated as crashed
const FEED_TIMEOUT_MS = 120 * 1000;

const FIND_VARIANT_BY_SKU = `#graphql
  query findVariantBySku($query: String!) {
    productVariants(first: 5, query: $query) {
      nodes {
        id
        sku
        product { id status }
        inventoryItem { id }
      }
    }
  }`;

const PRODUCT_SET = `#graphql
  mutation syncFrameProduct($identifier: ProductSetIdentifiers, $input: ProductSetInput!) {
    productSet(identifier: $identifier, input: $input, synchronous: true) {
      product {
        id
        status
        variants(first: 1) {
          nodes { id sku inventoryItem { id } }
        }
      }
      userErrors { field message code }
    }
  }`;

const UPDATE_VARIANT_PRICE = `#graphql
  mutation updateVariantPrice($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
    productVariantsBulkUpdate(productId: $productId, variants: $variants) {
      userErrors { field message }
    }
  }`;

// Starts a sync in the background and returns immediately with the run id.
// Only one run may be active at a time.
export async function startSync({ admin, trigger = "manual" }) {
  await prisma.syncRun.updateMany({
    where: { status: "running", startedAt: { lt: new Date(Date.now() - STALE_RUN_MS) } },
    data: { status: "failed", finishedAt: new Date() },
  });

  const active = await prisma.syncRun.findFirst({ where: { status: "running" } });
  if (active) return { alreadyRunning: true, runId: active.id };

  const run = await prisma.syncRun.create({ data: { trigger } });

  executeRun(run.id, admin).catch(async (error) => {
    console.error("Sync crashed", error);
    await writeLog(run.id, "error", null, `Sync stopped unexpectedly: ${error.message}`);
    await prisma.syncRun.update({
      where: { id: run.id },
      data: { status: "failed", finishedAt: new Date() },
    });
  });

  return { runId: run.id };
}

async function writeLog(runId, level, sku, message) {
  await prisma.syncLog.create({ data: { runId, level, sku, message } });
}

async function executeRun(runId, admin) {
  const counts = { created: 0, updated: 0, skipped: 0, failed: 0 };
  const log = (level, sku, message) => writeLog(runId, level, sku, message);

  try {
    const settings = await getSettings();
    if (!settings.feedUrl) throw new Error("No feed URL set. Add one under Pricing & settings.");
    if (!settings.locationId) {
      throw new Error("No inventory location selected. Choose one under Pricing & settings.");
    }

    await log("info", null, `Fetching feed from ${settings.feedUrl}`);
    const response = await fetch(settings.feedUrl, {
      signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Feed request failed with HTTP ${response.status}.`);

    const { items, errors } = parseFeed(await response.text());
    for (const error of errors) {
      counts.failed++;
      await log("error", error.sku, error.row ? `Row ${error.row}: ${error.message}` : error.message);
    }
    await log("info", null, `Feed parsed: ${items.length} valid product(s), ${errors.length} rejected.`);

    const seenSkus = new Set([
      ...items.map((item) => item.sku),
      ...errors.map((error) => error.sku).filter(Boolean),
    ]);

    await ensureDetailDefinitions(admin, log);
    const run = { weseeDown: false };

    for (const item of items) {
      try {
        counts[await syncItem(item, settings, admin, log, run)]++;
      } catch (error) {
        counts.failed++;
        await log("error", item.sku, error.message);
        await prisma.frame.updateMany({ where: { sku: item.sku }, data: { lastError: error.message } });
      }
    }

    // Products that were in an earlier feed but are gone now are reported, never deleted.
    const missing = await prisma.frame.findMany({
      where: { inSource: true, sku: { notIn: [...seenSkus] } },
      select: { sku: true },
    });
    for (const frame of missing) {
      await prisma.frame.update({ where: { sku: frame.sku }, data: { inSource: false } });
      await log("warn", frame.sku, "No longer in the feed. Left unchanged in Shopify; review manually.");
    }

    await finishRun(runId, counts, counts.failed > 0 ? "completed_with_errors" : "completed");
  } catch (error) {
    counts.failed++;
    await log("error", null, error.message);
    await finishRun(runId, counts, "failed");
  }
}

async function finishRun(runId, counts, status) {
  await prisma.syncRun.update({
    where: { id: runId },
    data: {
      status,
      finishedAt: new Date(),
      created: counts.created,
      updated: counts.updated,
      skipped: counts.skipped,
      failed: counts.failed,
    },
  });
}

// Returns "created" | "updated" | "skipped". Throws on a Shopify or data error.
async function syncItem(item, settings, admin, log, run, isRetry = false) {
  const frame = await prisma.frame.findUnique({ where: { sku: item.sku } });

  // Reuse a Shopify product with this SKU if one exists (prevents duplicates).
  const linked = frame?.shopifyProductId
    ? {
        productId: frame.shopifyProductId,
        variantId: frame.shopifyVariantId,
        inventoryItemId: frame.shopifyInventoryItemId,
        status: frame.shopifyStatus,
      }
    : await findShopifyVariantBySku(admin, item.sku);

  const isNewToShopify = !linked;
  const priceLocked = frame?.priceLocked ?? false;

  // Price, stock and images: the sheet value when filled in, otherwise Wesee's (asked live),
  // otherwise what was saved last time. Material / Size / Spec and the name use the same lookup.
  const wesee = await weseeDetailsFor(frame, item.sku, run, log, needsWesee(item));
  const source = resolveSource(item, wesee.product, frame);
  if (source.price === null) {
    throw new Error(
      "No price: the sheet has no price for this SKU and Wesee did not return one. Add a Price column to the sheet, or check the SKU in the Wesee catalog.",
    );
  }

  const price = priceLocked ? frame.price : calculatePrice(source.price, settings.markupPercent);

  const { quantity, isOutOfStock, warning } = normalizeStock(source.stock);
  if (warning) await log("warn", item.sku, warning);

  const status = resolveStatus({
    currentStatus: linked?.status,
    isNew: isNewToShopify,
    isOutOfStock,
    outOfStockAction: settings.outOfStockAction,
  });

  // Frame Material / Size / Spec: the sheet value when filled in, otherwise Wesee's.
  const metafields = buildMetafields(resolveDetails(item.details, wesee.details));

  // The sheet's name when it has one; otherwise the name saved for this product or Wesee's.
  const name = resolveName(item.name, frame?.name, wesee.name);
  if (!name) {
    if (Object.keys(wesee.save).length) {
      await prisma.frame.updateMany({ where: { sku: item.sku }, data: wesee.save });
    }
    throw new Error(
      "No product name: the sheet has no name for this SKU and Wesee did not return one. Add a name column to the sheet, or check the SKU in the Wesee catalog.",
    );
  }
  const detailData = {
    feedMaterial: item.details?.material ?? null,
    feedFrameSize: item.details?.frameSize ?? null,
    feedFrameSpec: item.details?.frameSpec ?? null,
    ...wesee.save,
  };

  const images = source.images;
  const hash = contentHash({
    name,
    description: item.description,
    specs: item.specs,
    images,
    price,
    quantity,
    // Left out when there are none, so products without details keep their existing hash.
    ...(metafields.length ? { metafields } : {}),
  });

  const unchanged =
    frame &&
    !isNewToShopify &&
    frame.contentHash === hash &&
    frame.shopifyStatus === status &&
    frame.inSource &&
    !frame.lastError;

  if (unchanged) {
    await prisma.frame.update({
      where: { sku: item.sku },
      data: { ...detailData, lastSyncedAt: new Date() },
    });
    return "skipped";
  }

  const imagesChanged = isNewToShopify || !frame || frame.images !== JSON.stringify(images);

  const input = {
    title: name,
    descriptionHtml: buildDescriptionHtml(item.description, item.specs),
    status,
    // The product's single default option. Shopify requires it whenever variants are set.
    productOptions: [{ name: "Title", position: 1, values: [{ name: "Default Title" }] }],
    variants: [
      {
        ...(linked?.variantId ? { id: linked.variantId } : {}),
        sku: item.sku,
        // Every product here is a single variant, so it uses Shopify's default option.
        optionValues: [{ optionName: "Title", name: "Default Title" }],
        price: formatMoney(price),
        inventoryQuantities: [
          { locationId: settings.locationId, name: "available", quantity },
        ],
      },
    ],
    ...(imagesChanged && images.length
      ? { files: images.map((url) => ({ originalSource: url, contentType: "IMAGE" })) }
      : {}),
    ...(metafields.length ? { metafields } : {}),
  };

  const response = await admin.graphql(PRODUCT_SET, {
    variables: {
      identifier: linked?.productId ? { id: linked.productId } : undefined,
      input,
    },
  });
  const json = await response.json();

  if (json.errors?.length) {
    throw new Error(`Shopify API error: ${json.errors.map((e) => e.message).join("; ")}`);
  }
  const payload = json.data?.productSet;
  if (!payload) throw new Error("Shopify returned no result for productSet.");
  // The linked product was deleted in Shopify admin: forget the old link and run this product
  // again. The second pass looks it up by SKU and, if it is really gone, creates it as a new draft.
  if (
    payload.userErrors?.length &&
    frame?.shopifyProductId &&
    !isRetry &&
    isMissingProductError(payload.userErrors)
  ) {
    await prisma.frame.update({
      where: { sku: item.sku },
      data: {
        shopifyProductId: null,
        shopifyVariantId: null,
        shopifyInventoryItemId: null,
        shopifyStatus: null,
        contentHash: null,
        images: "[]",
      },
    });
    await log("warn", item.sku, "Its Shopify product was deleted. Creating it again as a draft.");
    return syncItem(item, settings, admin, log, run, true);
  }
  if (payload.userErrors?.length) {
    throw new Error(`Shopify rejected the product: ${payload.userErrors.map((e) => e.message).join("; ")}`);
  }

  const product = payload.product;
  const variant = product.variants.nodes[0];

  const data = {
    name,
    description: item.description || null,
    specs: JSON.stringify(item.specs),
    images: JSON.stringify(images),
    ...detailData,
    sourcePrice: source.price,
    sourceStock: source.stock,
    price,
    stock: quantity,
    shopifyProductId: product.id,
    shopifyVariantId: variant.id,
    shopifyInventoryItemId: variant.inventoryItem.id,
    shopifyStatus: product.status,
    contentHash: hash,
    inSource: true,
    lastSyncedAt: new Date(),
    lastError: null,
  };

  if (frame) {
    await prisma.frame.update({ where: { sku: item.sku }, data });
  } else {
    await prisma.frame.create({ data: { sku: item.sku, priceLocked: false, ...data } });
  }

  await log(
    "info",
    item.sku,
    `${isNewToShopify ? "Created" : "Updated"} (${product.status}): price $${price}, stock ${quantity}${priceLocked ? ", price locked" : ""}.`,
  );

  return isNewToShopify ? "created" : "updated";
}

async function findShopifyVariantBySku(admin, sku) {
  const escaped = sku.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const response = await admin.graphql(FIND_VARIANT_BY_SKU, {
    variables: { query: `sku:"${escaped}"` },
  });
  const json = await response.json();

  // If the lookup fails we must not guess, or we could create a duplicate.
  if (json.errors?.length) {
    throw new Error(`SKU lookup failed: ${json.errors.map((e) => e.message).join("; ")}`);
  }

  const node = json.data?.productVariants?.nodes?.find((n) => n.sku === sku);
  if (!node) return null;

  return {
    productId: node.product.id,
    variantId: node.id,
    inventoryItemId: node.inventoryItem.id,
    status: node.product.status,
  };
}

// Pushes a manually edited price to Shopify right away.
export async function pushVariantPrice(admin, frame, price) {
  const response = await admin.graphql(UPDATE_VARIANT_PRICE, {
    variables: {
      productId: frame.shopifyProductId,
      variants: [{ id: frame.shopifyVariantId, price: formatMoney(price) }],
    },
  });
  const json = await response.json();
  const errors = json.data?.productVariantsBulkUpdate?.userErrors ?? [];
  if (errors.length) throw new Error(errors.map((e) => e.message).join("; "));
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function buildDescriptionHtml(description, specs) {
  const parts = [];
  if (description) parts.push(`<p>${escapeHtml(description)}</p>`);

  const entries = Object.entries(specs ?? {});
  if (entries.length) {
    const items = entries
      .map(([key, value]) => `<li><strong>${escapeHtml(key)}:</strong> ${escapeHtml(value)}</li>`)
      .join("");
    parts.push(`<h3>Specifications</h3><ul>${items}</ul>`);
  }

  return parts.join("");
}
