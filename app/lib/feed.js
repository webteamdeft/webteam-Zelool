import { createHash } from "node:crypto";

// Parses the supplier feed. Accepts a JSON array of objects, or CSV with a header row.
// Returns { items, errors } so one bad row never stops the whole feed.
//
// Accepted field names (first match wins):
//   sku | SKU | Frame SKU
//   frame_material | material     (optional; overrides the Wesee catalog value)
//   frame_size | size             (optional; e.g. 52-18-140)
//   frame_spec | spec             (optional; e.g. Rectangle · Full rim · Black)
//   name | title                  (optional; when blank the Wesee catalog name is used)
//   price | source_price          (optional; blank = Wesee price. This is the SOURCE price, before markup)
//   stock | quantity | qty        (optional; blank = Wesee stock)
//   images | image      (JSON array, or URLs separated by "|" or ","; optional, blank = Wesee images)
// Only the SKU is required: a sheet that is just a list of SKUs syncs everything from Wesee.
//   description
//   specs               (JSON object, or "Key: value | Key: value")

export function parseFeed(text) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) {
    return { items: [], errors: [{ row: 0, sku: null, message: "Feed is empty." }] };
  }

  let rows;
  try {
    rows = /^[[{]/.test(trimmed) ? parseJsonRows(trimmed) : parseCsvRows(trimmed);
  } catch (error) {
    return { items: [], errors: [{ row: 0, sku: null, message: `Could not parse feed: ${error.message}` }] };
  }

  if (rows.length === 0) {
    return { items: [], errors: [{ row: 0, sku: null, message: "Feed contains no product rows." }] };
  }

  const items = [];
  const errors = [];
  const seen = new Set();

  rows.forEach((raw, index) => {
    const row = index + 1;
    const result = normalizeRow(raw);

    if (result.error) {
      errors.push({ row, sku: result.sku, message: result.error });
      return;
    }
    if (seen.has(result.item.sku)) {
      errors.push({ row, sku: result.item.sku, message: "Duplicate SKU in feed; first occurrence used." });
      return;
    }
    seen.add(result.item.sku);
    items.push(result.item);
  });

  return { items, errors };
}

export function contentHash(fields) {
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

function parseJsonRows(text) {
  const data = JSON.parse(text);
  if (!Array.isArray(data)) throw new Error("JSON feed must be an array of products.");
  return data;
}

// Header names are matched case-insensitively and ignore surrounding spaces (trim() also
// drops a leading byte-order mark from Excel/Sheets exports) and
// spaces inside the name: "Price", " PRICE ", "Source Price" all work.
function normalizeKey(key) {
  return String(key).trim().toLowerCase().replace(/\s+/g, "_");
}

function normalizeRow(raw) {
  const fields = {};
  for (const [key, value] of Object.entries(raw ?? {})) {
    const normalized = normalizeKey(key);
    if (!(normalized in fields)) fields[normalized] = value;
  }

  const pick = (...keys) => {
    for (const key of keys) {
      const value = fields[key];
      if (value !== undefined && value !== null && String(value).trim() !== "") return value;
    }
    return undefined;
  };

  const sku = String(pick("sku", "frame_sku") ?? "").trim();
  if (!sku) return { error: "Missing SKU.", sku: null };

  // Optional: a row without a name gets its name from the Wesee catalog during sync.
  const name = String(pick("name", "title") ?? "").trim();

  const priceRaw = pick("price", "source_price");
  // Price, stock and images are optional. A blank one is null (or an empty list) here and the
  // sync fills it from the Wesee catalog. A value that is filled in but unusable is still an error.
  let price = null;
  if (priceRaw !== undefined) {
    price = Number(String(priceRaw).replace(/[$\s]/g, ""));
    if (!Number.isFinite(price) || price < 0) return { error: `Invalid price: ${priceRaw}`, sku };
  }

  const stockRaw = pick("stock", "quantity", "qty");
  const stock = stockRaw === undefined ? null : Math.trunc(Number(stockRaw));
  if (stock !== null && !Number.isFinite(stock)) return { error: `Invalid stock: ${stockRaw}`, sku };

  const images = parseImages(pick("images", "image"));
  const specs = parseSpecs(pick("specs"));
  const description = String(pick("description") ?? "").trim();

  // The client's sheet columns. A filled-in cell overrides the Wesee catalog value;
  // "fame_material" is the header as it is spelled in the client's sheet.
  const cell = (...keys) => {
    const value = pick(...keys);
    return value === undefined ? null : String(value).trim();
  };
  const details = {
    material: cell("frame_material", "fame_material", "material"),
    frameSize: cell("frame_size", "size"),
    frameSpec: cell("frame_spec", "spec"),
  };

  return {
    sku,
    item: { sku, name, price, stock, images, specs, description, details },
  };
}

function parseImages(value) {
  if (value === undefined) return [];
  const list = Array.isArray(value)
    ? value
    : String(value).split(/[|,]/);
  return list
    .map((url) => String(url).trim())
    .filter((url) => /^https?:\/\//i.test(url));
}

function parseSpecs(value) {
  if (value === undefined) return {};
  if (typeof value === "object" && !Array.isArray(value)) return value;

  const text = String(value).trim();
  if (text.startsWith("{")) {
    try {
      return JSON.parse(text);
    } catch {
      // fall through to key:value parsing
    }
  }

  const specs = {};
  for (const part of text.split("|")) {
    const idx = part.indexOf(":");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) specs[key] = val;
  }
  return specs;
}

// RFC 4180-style CSV: quoted fields, escaped quotes ("") and embedded newlines.
export function parseCsvRows(text) {
  const records = [];
  let field = "";
  let record = [];
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      record.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      record.push(field);
      records.push(record);
      field = "";
      record = [];
    } else {
      field += ch;
    }
  }

  if (inQuotes) throw new Error("Unclosed quote in CSV.");
  if (field !== "" || record.length) {
    record.push(field);
    records.push(record);
  }

  const [header, ...body] = records.filter((r) => r.some((c) => c.trim() !== ""));
  if (!header) return [];

  const keys = header.map((h) => h.trim());
  return body.map((values) =>
    Object.fromEntries(keys.map((key, idx) => [key, values[idx] ?? ""])),
  );
}
