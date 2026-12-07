import { authenticate } from "../shopify.server";
import { errorResponse, getProductBySku } from "../lib/wesee.server";

// GET /api/products/:sku  ->  the single product, or 404 if the SKU is not in Wesee.
export const loader = async ({ request, params }) => {
  await authenticate.admin(request);

  const sku = String(params.sku ?? "").trim();
  if (!sku) return Response.json({ error: { code: "BAD_REQUEST", message: "SKU is required." } }, { status: 400 });

  try {
    return Response.json(await getProductBySku(sku));
  } catch (error) {
    return errorResponse(error);
  }
};
