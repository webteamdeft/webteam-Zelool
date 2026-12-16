// Adds a Wesee catalog product to the Products list (the local Frame table) so it can be
// found by SKU and published. Used when a SKU is assigned from the catalog or pasted on Products.
//
// This only writes to the local database. It does not create anything in Shopify. The next sync
// creates the Shopify product, and only if the SKU is also in the supplier feed.
import prisma from "../db.server";
import { getSettings } from "./settings.server.js";
import { calculatePrice } from "./pricing.js";
import { getProductBySku, WeseeError } from "./wesee.server.js";
import { frameDetails, normalizeImages, parseNumber, planFill } from "./wesee-format.js";

const FILL_CONCURRENCY = 5;

// Fills in Material / Frame Size / Frame Spec / Wesee ID for products that were on the list
// before those columns existed (or that came from the supplier feed). Local database only.
// Returns { filled, notFound, remaining, error }. A Wesee outage stops the run and is reported
// in `error`; the products it did not reach stay pending and are picked up by the next run.
export async function fillFrameDetails({ limit = 100 } = {}) {
  const pending = await prisma.frame.findMany({
    where: { detailsFetchedAt: null },
    orderBy: { sku: "asc" },
    take: limit,
    select: { id: true, sku: true, images: true },
  });

  let filled = 0;
  let notFound = 0;
  let error = null;

  for (let i = 0; i < pending.length && !error; i += FILL_CONCURRENCY) {
    const batch = pending.slice(i, i + FILL_CONCURRENCY);
    const plans = await Promise.all(
      batch.map(async (frame) => {
        try {
          return planFill({ product: await getProductBySku(frame.sku) });
        } catch (err) {
          return planFill({ error: { code: err?.code, message: err?.message } });
        }
      }),
    );

    for (const [index, plan] of plans.entries()) {
      const frame = batch[index];
      if (plan.action === "stop") {
        error = plan.message;
        continue;
      }
      const { images, ...details } = plan.data ?? {};
      const hasNoImages = !frame.images || frame.images === "[]";
      await prisma.frame.update({
        where: { id: frame.id },
        data: {
          ...details,
          ...(plan.action === "save" && hasNoImages && images.length
            ? { images: JSON.stringify(images) }
            : {}),
          detailsFetchedAt: new Date(),
        },
      });
      if (plan.action === "save") filled++;
      else notFound++;
    }
  }

  const remaining = await prisma.frame.count({ where: { detailsFetchedAt: null } });
  return { filled, notFound, remaining, error };
}

// Returns { status: "added" | "exists", frame }. Throws WeseeError when Wesee has no such SKU
// or its price is unusable. An existing Frame is never overwritten, so prices and locks stay as they are.
export async function addFrameFromWesee(rawSku) {
  const sku = String(rawSku ?? "").trim();
  if (!sku) throw new WeseeError("BAD_REQUEST", "SKU is required.");

  const existing = await prisma.frame.findUnique({ where: { sku } });
  if (existing) return { status: "exists", frame: existing };

  const product = await getProductBySku(sku);

  const sourcePrice = parseNumber(product.price);
  if (sourcePrice === null || sourcePrice < 0) {
    throw new WeseeError("BAD_DATA", `Wesee has no valid price for SKU ${sku}.`);
  }

  const settings = await getSettings();
  const inventory = parseNumber(product.inventory);
  const stock = inventory === null ? 0 : Math.max(0, Math.trunc(inventory));

  try {
    const frame = await prisma.frame.create({
      data: {
        sku,
        name: String(product.name ?? sku).trim() || sku,
        images: JSON.stringify(normalizeImages(product.images_url)),
        ...frameDetails(product),
        detailsFetchedAt: new Date(),
        sourcePrice,
        sourceStock: inventory === null ? 0 : Math.trunc(inventory),
        price: calculatePrice(sourcePrice, settings.markupPercent),
        priceLocked: false,
        stock,
        shopifyStatus: null,
        inSource: true,
      },
    });
    return { status: "added", frame };
  } catch (error) {
    // Another request may have created the same SKU between the check and the insert.
    if (error?.code === "P2002") {
      const frame = await prisma.frame.findUnique({ where: { sku } });
      return { status: "exists", frame };
    }
    throw error;
  }
}
