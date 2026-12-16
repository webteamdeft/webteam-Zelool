// Frame Material / Frame Size / Frame Spec: the three details from the client's product sheet
// that are sent to Shopify as product metafields. Pure helpers, safe for server and tests.
//
// Source of each value: the feed sheet when its cell is filled in, otherwise the Wesee catalog.

export const DETAIL_NAMESPACE = "custom";
export const DETAIL_TYPE = "single_line_text_field";

// field = the key used in the app; key = the Shopify metafield key; name = label in Shopify admin.
export const DETAIL_METAFIELDS = [
  { field: "material", key: "frame_material", name: "Frame Material" },
  { field: "frameSize", key: "frame_size", name: "Frame Size" },
  { field: "frameSpec", key: "frame_spec", name: "Frame Spec" },
];

const clean = (value) => {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text === "" ? null : text;
};

// Product name for Shopify: the sheet's name when it has one, then the name already saved for
// this product (set when it was added from Wesee or by an earlier sync), then Wesee's name.
// Null when none exists; the sync reports that product as an error and does not create it.
export function resolveName(feedName, savedName, weseeName) {
  return clean(feedName) ?? clean(savedName) ?? clean(weseeName);
}

const toNumber = (value) => {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

const httpUrls = (value) => {
  let list = value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      list = Array.isArray(parsed) ? parsed : value.split(/[|,]/);
    } catch {
      list = value.split(/[|,]/);
    }
  }
  if (!Array.isArray(list)) return [];
  return list.map((url) => String(url).trim()).filter((url) => /^https?:\/\//i.test(url));
};

// Source price, stock and images for one product. For each of the three: the sheet value when it
// is filled in, otherwise the live Wesee value, otherwise what the app saved last time (used when
// Wesee can't be reached). `price` is null when no source has one; the sync reports that product.
//   item:  { price: number|null, stock: number|null, images: string[] }  (from the feed sheet)
//   weseeProduct: the Wesee catalog product, or null when it was not or could not be looked up
//   frame: the saved product row, or null
export function resolveSource(item, weseeProduct, frame) {
  const weseePrice = toNumber(weseeProduct?.price);
  const weseeStock = toNumber(weseeProduct?.inventory);
  const sheetImages = httpUrls(item?.images);
  const weseeImages = httpUrls(weseeProduct?.images_url);

  return {
    price:
      item?.price ??
      (weseePrice !== null && weseePrice >= 0 ? weseePrice : null) ??
      (weseeProduct ? null : toNumber(frame?.sourcePrice)),
    stock:
      item?.stock ??
      (weseeStock !== null ? Math.trunc(weseeStock) : null) ??
      (weseeProduct ? null : toNumber(frame?.sourceStock)) ??
      0,
    images: sheetImages.length
      ? sheetImages
      : weseeImages.length
        ? weseeImages
        : weseeProduct
          ? []
          : httpUrls(frame?.images),
  };
}

// True when the sheet leaves price, stock or images blank, so Wesee has to be asked.
export function needsWesee(item) {
  return item?.price == null || item?.stock == null || !(item?.images?.length > 0);
}

// The sheet wins; Wesee fills whatever the sheet leaves blank.
export function resolveDetails(feedDetails, weseeDetails) {
  return Object.fromEntries(
    DETAIL_METAFIELDS.map(({ field }) => [
      field,
      clean(feedDetails?.[field]) ?? clean(weseeDetails?.[field]),
    ]),
  );
}

// Metafields for Shopify's productSet. A blank value is left out, so it never overwrites
// something already in Shopify with an empty string (Shopify rejects empty metafield values).
export function buildMetafields(details) {
  return DETAIL_METAFIELDS.filter(({ field }) => clean(details?.[field])).map(({ field, key }) => ({
    namespace: DETAIL_NAMESPACE,
    key,
    type: DETAIL_TYPE,
    value: clean(details[field]),
  }));
}
