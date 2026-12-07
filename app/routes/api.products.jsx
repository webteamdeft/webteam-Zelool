import { authenticate } from "../shopify.server";
import { errorResponse, getProducts, parseListParams } from "../lib/wesee.server";

// GET /api/products?page=1&per_page=20&material=&shape=&frame_type=&genders=&color=
// Returns { items, total, page, last_page }. Requires an authenticated admin session.
export const loader = async ({ request }) => {
  await authenticate.admin(request);

  const { page, perPage, filters } = parseListParams(new URL(request.url).searchParams);

  try {
    const result = await getProducts({ page, perPage, filters });
    return Response.json({
      items: result.items,
      total: result.total,
      page: result.page,
      last_page: result.lastPage,
    });
  } catch (error) {
    return errorResponse(error);
  }
};
