// Publishing selected frames: Draft -> Active in Shopify, plus Online Store availability.
// Only the SKUs that are passed in are touched. Everything else stays Draft.
import prisma from "../db.server";
import { getSettings } from "./settings.server.js";
import { MAX_PUBLISH_PER_REQUEST } from "./publish.js";

const CONCURRENCY = 4;

const PUBLISH_PRODUCT = `#graphql
  mutation publishFrameProduct($product: ProductUpdateInput!) {
    productUpdate(product: $product) {
      product { id status }
      userErrors { field message }
    }
  }`;

const PUBLICATIONS = `#graphql
  query salesChannelPublications {
    publications(first: 25) {
      nodes { id name }
    }
  }`;

const PUBLISHABLE_PUBLISH = `#graphql
  mutation publishToOnlineStore($id: ID!, $input: [PublicationInput!]!) {
    publishablePublish(id: $id, input: $input) {
      userErrors { field message }
    }
  }`;

function graphqlErrors(json, path) {
  if (json.errors?.length) return json.errors.map((e) => e.message).join("; ");
  const userErrors = json.data?.[path]?.userErrors ?? [];
  return userErrors.length ? userErrors.map((e) => e.message).join("; ") : null;
}

// Finds the Online Store sales channel. Returns null if it isn't found.
async function findOnlineStorePublicationId(admin) {
  const response = await admin.graphql(PUBLICATIONS);
  const json = await response.json();
  if (json.errors?.length) {
    throw new Error(`Could not read sales channels: ${json.errors.map((e) => e.message).join("; ")}`);
  }
  const node = (json.data?.publications?.nodes ?? []).find(
    (p) => p.name?.toLowerCase() === "online store",
  );
  return node?.id ?? null;
}

async function runPool(items, limit, worker) {
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await worker(item);
    }
  });
  await Promise.all(runners);
}

// Publishes the frames with these SKUs. Returns one result per SKU:
// { sku, ok, error?, warning? }
export async function publishFrames({ admin, skus }) {
  if (skus.length > MAX_PUBLISH_PER_REQUEST) {
    throw new Error(`Publish at most ${MAX_PUBLISH_PER_REQUEST} products at a time.`);
  }

  const settings = await getSettings();
  const frames = await prisma.frame.findMany({ where: { sku: { in: skus } } });
  const bySku = new Map(frames.map((f) => [f.sku, f]));

  const run = await prisma.syncRun.create({ data: { trigger: "publish", status: "running" } });
  const log = (level, sku, message) =>
    prisma.syncLog.create({ data: { runId: run.id, level, sku, message } });

  const results = [];

  let onlineStoreId = null;
  try {
    onlineStoreId = await findOnlineStorePublicationId(admin);
  } catch (error) {
    await log("warn", null, `${error.message} Products will be published in admin only.`);
  }
  if (!onlineStoreId) {
    await log(
      "warn",
      null,
      "Online Store sales channel not found. Products will be Active in admin but may not appear on the storefront.",
    );
  }

  await runPool(skus, CONCURRENCY, async (sku) => {
    const frame = bySku.get(sku);
    if (!frame) {
      results.push({ sku, ok: false, error: "Not in the product list or in Wesee. Check the SKU." });
      return;
    }
    if (!frame.shopifyProductId) {
      const message =
        "Not in Shopify yet. Run a sync first; the sync only creates products that are in the supplier feed.";
      results.push({ sku, ok: false, error: message });
      await log("error", sku, message);
      return;
    }

    try {
      const response = await admin.graphql(PUBLISH_PRODUCT, {
        variables: { product: { id: frame.shopifyProductId, status: "ACTIVE" } },
      });
      const json = await response.json();
      const error = graphqlErrors(json, "productUpdate");
      if (error) throw new Error(error);

      const status = json.data.productUpdate.product.status;

      let warning = null;
      if (onlineStoreId) {
        const channelResponse = await admin.graphql(PUBLISHABLE_PUBLISH, {
          variables: { id: frame.shopifyProductId, input: [{ publicationId: onlineStoreId }] },
        });
        const channelJson = await channelResponse.json();
        const channelError = graphqlErrors(channelJson, "publishablePublish");
        if (channelError) warning = `Active, but not added to Online Store: ${channelError}`;
      } else {
        warning = "Active in admin only (no Online Store channel found).";
      }

      if (frame.stock <= 0 && settings.outOfStockAction === "draft") {
        warning = [warning, "Stock is 0 and the zero-stock rule is 'draft', so the next sync will move it back to Draft."]
          .filter(Boolean)
          .join(" ");
      }

      await prisma.frame.update({
        where: { id: frame.id },
        data: { shopifyStatus: status, lastError: null },
      });
      await log("info", sku, warning ? `Published (${warning})` : "Published.");
      results.push({ sku, ok: true, warning });
    } catch (error) {
      await prisma.frame.update({ where: { id: frame.id }, data: { lastError: error.message } });
      await log("error", sku, `Publish failed: ${error.message}`);
      results.push({ sku, ok: false, error: error.message });
    }
  });

  const failed = results.filter((r) => !r.ok).length;
  await prisma.syncRun.update({
    where: { id: run.id },
    data: {
      status: failed ? "completed_with_errors" : "completed",
      finishedAt: new Date(),
      updated: results.length - failed,
      failed,
    },
  });

  // Keep the order the client selected.
  const order = new Map(skus.map((sku, i) => [sku, i]));
  return results.sort((a, b) => order.get(a.sku) - order.get(b.sku));
}
