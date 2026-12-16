// Display rules for Wesee product data. Pure functions, so they can be tested and used on the server.
//  - empty string / null / undefined  -> "-"
//  - numeric strings like "134.0000"  -> "134"  (numeric fields only; SKUs keep their zeros)
//  - yes/no style values              -> "Yes" / "No"
// Dates are formatted on the server so the page renders identically on the server and in the browser.

const isBlank = (value) =>
  value === null || value === undefined || (typeof value === "string" && value.trim() === "");

export function displayText(value) {
  return isBlank(value) ? "-" : String(value).trim();
}

export function displayNumber(value) {
  if (isBlank(value)) return "-";
  const n = Number(value);
  return Number.isFinite(n) ? String(n) : String(value).trim();
}

export function displayBool(value) {
  if (isBlank(value)) return "-";
  if (value === true || value === 1 || /^(1|yes|true)$/i.test(String(value).trim())) return "Yes";
  if (value === false || value === 0 || /^(0|no|false)$/i.test(String(value).trim())) return "No";
  return displayText(value);
}

export function displayDate(value, { withTime = false } = {}) {
  if (isBlank(value)) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return displayText(value);
  return withTime
    ? date.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })
    : date.toLocaleDateString("en-US", { dateStyle: "medium" });
}

export function parseNumber(value) {
  if (isBlank(value)) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

// Sale is active when a sale price exists and "now" is within the promotion window (inclusive).
export function isSaleActive(product, now = new Date()) {
  const sale = parseNumber(product.sale_price);
  if (sale === null) return false;
  const start = isBlank(product.promotion_start_date) ? NaN : new Date(product.promotion_start_date).getTime();
  const end = isBlank(product.promotion_end_date) ? NaN : new Date(product.promotion_end_date).getTime();
  if (Number.isNaN(start) || Number.isNaN(end)) return false;
  const t = now.getTime();
  return t >= start && t <= end;
}

export function stockStatus(inventory) {
  const n = parseNumber(inventory);
  if (n === null) return { label: "-", tone: "neutral" };
  return n > 0
    ? { label: `In stock (${displayNumber(n)})`, tone: "success" }
    : { label: "Out of stock", tone: "critical" };
}

// images_url may be an array or a comma/pipe-separated string.
export function normalizeImages(value) {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  if (isBlank(value)) return [];
  return String(value)
    .split(/[|,]/)
    .map((v) => v.trim())
    .filter(Boolean);
}

// The client's product sheet columns that come from Wesee: ID, Frame Material, Frame Size, Frame Spec.
//  - Frame Size: lens width - bridge - temple length, e.g. "52-18-140". Null unless all three exist.
//  - Frame Spec: shape, frame type and colour, e.g. "Rectangle · Full rim · Black".
// Anything Wesee leaves blank is null, and the Products list shows it as "-".
export function frameDetails(product) {
  const text = (value) => (isBlank(value) ? null : String(value).trim());

  const measurements = [product?.lens_width, product?.frame_bridge, product?.temple_length];
  const frameSize = measurements.some(isBlank) ? null : measurements.map(displayNumber).join("-");

  const specParts = [product?.shape, product?.frame_type, product?.color].map(text).filter(Boolean);

  return {
    weseeId: text(product?.id),
    material: text(product?.material),
    frameSize,
    frameSpec: specParts.length ? specParts.join(" · ") : null,
  };
}

// First stored image URL for the Products list thumbnail, or null.
// Stored images are a JSON array of URLs; only http(s) URLs are shown.
export function firstImage(imagesJson) {
  try {
    const list = JSON.parse(imagesJson ?? "[]");
    const url = Array.isArray(list) ? list[0] : null;
    return typeof url === "string" && /^https?:\/\//i.test(url) ? url : null;
  } catch {
    return null;
  }
}

// Decides what to do with one Wesee lookup when filling in details for an existing product.
//   { product }                -> save its details (and images, for products that have none)
//   NOT_FOUND                  -> stamp it as checked, so it is not looked up again on every click
//   any other error (outage)   -> stop the run and leave the product for the next try
export function planFill(outcome) {
  if (outcome.product) {
    return {
      action: "save",
      data: { ...frameDetails(outcome.product), images: normalizeImages(outcome.product.images_url) },
    };
  }
  if (outcome.error?.code === "NOT_FOUND") return { action: "stamp" };
  return { action: "stop", message: outcome.error?.message ?? "Wesee lookup failed." };
}

export function formatProductCard(product, now = new Date()) {
  const sale = isSaleActive(product, now);
  const stock = stockStatus(product.inventory);
  return {
    sku: displayText(product.sku),
    name: displayText(product.name),
    image: normalizeImages(product.images_url)[0] ?? null,
    price: displayNumber(product.price),
    salePrice: sale ? displayNumber(product.sale_price) : null,
    stock,
  };
}

const LABELS = {
  id: "ID",
  sku: "SKU",
  name: "Name",
  prescription_type: "Prescription type",
  created_time: "Created",
  price: "Price",
  sale_price: "Sale price",
  promotion_start_date: "Promotion start",
  promotion_end_date: "Promotion end",
  material: "Material",
  genders: "Genders",
  shape: "Shape",
  frame_type: "Frame type",
  color: "Color",
  spring_hinge: "Spring hinge",
  progressive: "Progressive",
  adjustable_nosepads: "Adjustable nosepads",
  clip: "Clip",
  frame_width: "Frame width (mm)",
  temple_length: "Temple length (mm)",
  frame_bridge: "Frame bridge (mm)",
  lens_width: "Lens width (mm)",
  lens_height: "Lens height (mm)",
  minimum_pd: "Minimum PD (mm)",
  maximum_pd: "Maximum PD (mm)",
  rx_range: "Rx range",
  weight: "Weight",
  unit_of_weight: "Unit of weight",
  inventory: "Inventory",
};

const SECTIONS = [
  {
    title: "Basic information",
    fields: [
      ["id", displayNumber],
      ["sku", displayText],
      ["name", displayText],
      ["prescription_type", displayText],
      ["created_time", (v) => displayDate(v, { withTime: true })],
      ["price", displayNumber],
      ["sale_price", displayNumber],
      ["promotion_start_date", displayDate],
      ["promotion_end_date", displayDate],
    ],
  },
  {
    title: "Frame details",
    fields: [
      ["material", displayText],
      ["genders", displayText],
      ["shape", displayText],
      ["frame_type", displayText],
      ["color", displayText],
    ],
  },
  {
    title: "Features",
    fields: [
      ["spring_hinge", displayBool],
      ["progressive", displayBool],
      ["adjustable_nosepads", displayBool],
      ["clip", displayBool],
    ],
  },
  {
    title: "Measurements (mm)",
    fields: [
      ["frame_width", displayNumber],
      ["temple_length", displayNumber],
      ["frame_bridge", displayNumber],
      ["lens_width", displayNumber],
      ["lens_height", displayNumber],
      ["minimum_pd", displayNumber],
      ["maximum_pd", displayNumber],
      ["rx_range", displayText],
      ["weight", displayNumber],
      ["unit_of_weight", displayText],
    ],
  },
  {
    title: "Stock",
    fields: [["inventory", displayNumber]],
  },
];

const SHOWN_KEYS = new Set([
  "images_url",
  ...SECTIONS.flatMap((s) => s.fields.map(([key]) => key)),
]);

// Builds every section for the detail page. Any field the API returns that isn't listed above
// is added under "Other fields", so no data is hidden.
export function formatProductDetail(product, now = new Date()) {
  const sections = SECTIONS.map((section) => ({
    title: section.title,
    rows: section.fields.map(([key, format]) => ({
      label: LABELS[key] ?? key,
      value: format(product[key]),
    })),
  }));

  const extraRows = Object.keys(product)
    .filter((key) => !SHOWN_KEYS.has(key))
    .sort()
    .map((key) => {
      const raw = product[key];
      const value = typeof raw === "object" && raw !== null ? JSON.stringify(raw) : raw;
      return { label: key, value: displayText(value) };
    });
  if (extraRows.length) sections.push({ title: "Other fields", rows: extraRows });

  const stock = stockStatus(product.inventory);
  const sale = isSaleActive(product, now);

  return {
    title: displayText(product.name),
    sku: displayText(product.sku),
    images: normalizeImages(product.images_url),
    price: displayNumber(product.price),
    salePrice: sale ? displayNumber(product.sale_price) : null,
    stock,
    sections,
  };
}
