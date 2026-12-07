// Adds a Wesee catalog product to the Products list (the local Frame table) so it can be
// found by SKU and published. Used when a SKU is assigned from the catalog or pasted on Products.
//
// This only writes to the local database. It does not create anything in Shopify. The next sync
// creates the Shopify product, and only if the SKU is also in the supplier feed.
import prisma from "../db.server";
import { getSettings } from "./settings.server.js";
import { calculatePrice } from "./pricing.js";
import { getProductBySku, WeseeError } from "./wesee.server.js";
import { normalizeImages, parseNumber } from "./wesee-format.js";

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
