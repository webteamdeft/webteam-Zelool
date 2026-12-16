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
