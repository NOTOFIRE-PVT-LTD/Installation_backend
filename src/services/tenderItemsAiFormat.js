const ApiError = require('../utils/ApiError');

const MAX_TEXT_CHARS = 120_000;
const MAX_SCAN_IMAGES = 12;
const MAX_TOTAL_IMAGE_CHARS = 8_000_000;
const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const DATA_URL_RE = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i;

const SYSTEM_PROMPT = `You extract line items from Indian railway / government tender or LOA PDFs (text or scanned page images).
Return ONLY valid JSON (no markdown) with this shape:
{
  "items": [
    { "itemName": string, "quantity": number|null, "amount": number|null }
  ],
  "amountUnit": "" | "lakh" | "crore",
  "notes": string
}

Rules:
- Prefer real supply/work item rows. Skip schedule titles, section headers, totals, page numbers, and "At Par" only rows.
- itemName MUST be a short main product/equipment name only (about 2–6 words). Do NOT paste the full technical description, specs, frequency ranges, model clauses, or multi-line Item Desc text.
- Derive the short name from Item Desc / Item Description / Particulars / Description. Examples of good itemName values:
  "Monitor Module", "Control Module/Output Module", "Isolator Module", "CO2 - 6.5 Kg",
  "Control Panel + GSM", "Multi Sensor Detector", "MCP", "ASD", "Hooter",
  "Unarmoured Cable", "Armoured Cable", "LHS Module", "LHS Cable",
  "Flexible Conduit - Dia 20mm", "Existing Fire Alarm System".
- If the description starts with "Supply of …", drop boilerplate and keep the product name (e.g. "true RMS digital multi meter" → "Digital Multimeter").
- Keep size/capacity in the short name when it defines the product (e.g. "CO2 - 6.5 Kg", "Flexible Conduit - Dia 20mm").
- quantity: from Item Qty / Qty / Quantity. Numbers only.
- amount: prefer Bid Amount (Rs) when present; else Advt. Value / Advertised Value / Amount / Total Value. Convert if the column is in lakhs or crores to absolute rupees and set amountUnit accordingly.
- If a field is missing, use null.
- Do not invent items that are not in the document.
- Keep duplicate product rows if the PDF lists them separately (do not merge).`;

function pickTopPages(pageChunks) {
  const scored = pageChunks.map((chunk, idx) => {
    const pipeCount = (chunk.match(/\|/g) || []).length;
    const hasHints = /\b(item|qty|quantity|amount|bid|advt|schedule|loa|acceptance)\b/i.test(chunk);
    const score = pipeCount * 3 + (hasHints ? 10 : 0) + (idx === 0 ? 20 : 0);
    return { idx, chunk, score };
  });
  const picked = new Set();
  let total = 0;
  for (const entry of [...scored].sort((a, b) => b.score - a.score || a.idx - b.idx)) {
    if (total + entry.chunk.length + 2 > MAX_TEXT_CHARS) continue;
    picked.add(entry.idx);
    total += entry.chunk.length + 2;
  }
  if (!picked.size) return '';
  return scored
    .filter((entry) => picked.has(entry.idx))
    .map((entry) => entry.chunk.trim())
    .join('\n\n');
}

function trimPdfText(text, { allowEmpty = false } = {}) {
  const raw = String(text || '').replace(/\u0000/g, '').trim();
  if (!raw) {
    if (allowEmpty) return '';
    throw new ApiError(400, 'PDF text is empty');
  }
  if (raw.length <= MAX_TEXT_CHARS) return raw;

  const pageChunks = raw.split(/(?=^--- Page \d+ ---$)/m).filter(Boolean);
  if (pageChunks.length > 1) {
    const merged = pickTopPages(pageChunks);
    if (merged.length > 0) return `${merged}\n\n[Truncated non-item pages for length]`;
  }
  return `${raw.slice(0, MAX_TEXT_CHARS)}\n\n[Truncated for length]`;
}

function parseSingleImage(entry, index) {
  const rawString = typeof entry === 'string' ? entry.trim() : '';
  const dataUrlMatch = rawString ? rawString.match(DATA_URL_RE) : null;
  let mimeType = 'image/jpeg';
  let base64 = '';

  if (dataUrlMatch) {
    mimeType = dataUrlMatch[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : dataUrlMatch[1].toLowerCase();
    base64 = dataUrlMatch[2].replace(/\s+/g, '');
  } else if (entry && typeof entry === 'object' && typeof entry.data === 'string') {
    const rawMime = String(entry.mimeType || 'image/jpeg').toLowerCase().trim();
    mimeType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
    base64 = entry.data.replace(/\s+/g, '');
  } else if (rawString && /^[A-Za-z0-9+/=\s]+$/.test(rawString)) {
    base64 = rawString.replace(/\s+/g, '');
  }

  if (!ALLOWED_IMAGE_MIMES.has(mimeType) || !base64) {
    throw new ApiError(400, `Invalid scanned PDF page image at index ${index}`);
  }
  return { mimeType, base64 };
}

function normalizeImages(images) {
  if (!Array.isArray(images) || images.length === 0) return [];
  if (images.length > MAX_SCAN_IMAGES) {
    throw new ApiError(400, `Too many scanned PDF pages (max ${MAX_SCAN_IMAGES})`);
  }

  let totalChars = 0;
  return images.map((entry, idx) => {
    const parsed = parseSingleImage(entry, idx);
    totalChars += parsed.base64.length;
    if (totalChars > MAX_TOTAL_IMAGE_CHARS) {
      throw new ApiError(400, 'Scanned PDF page images exceed maximum allowed size');
    }
    return parsed;
  });
}

function shortenItemName(name) {
  let text = String(name || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';

  text = text.replace(/^(?:supply|providing|installation|erection)\s+of\s+/i, '').trim();
  text = text.split(/\s+(?:with|having) the following\b/i)[0];
  text = text.split(/\s+(?:as per|confirming to|conforming to)\b/i)[0];
  text = text.split(/\s+\d+\.\s+/)[0];
  text = text.replace(/[.;,:]+$/g, '').trim();

  if (text.length > 72) {
    const clause = text.split(/\s+-\s+|\s+–\s+/)[0].trim();
    text = clause.length >= 8 && clause.length < text.length ? clause : text.slice(0, 72).trim();
  }
  return text;
}

function parseNumericField(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = Number(String(raw).replace(/,/g, ''));
  return Number.isFinite(num) ? num : null;
}

function normalizeItems(items) {
  if (!Array.isArray(items)) return [];
  return items
    .map((item) => {
      const itemName = shortenItemName(item?.itemName || item?.name || item?.description);
      if (!itemName) return null;
      const quantity = parseNumericField(item?.quantity ?? item?.qty ?? item?.itemQty);
      const amount = parseNumericField(item?.amount ?? item?.bidAmount ?? item?.advtValue ?? item?.value);
      return {
        itemName,
        quantity,
        amount: amount === null ? null : Math.round(amount * 100) / 100,
      };
    })
    .filter(Boolean);
}

function extractJsonObject(text) {
  const raw = String(text || '').trim();
  if (!raw) throw new ApiError(502, 'AI returned an empty response');

  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new ApiError(502, 'AI response was not valid JSON');
  }
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    throw new ApiError(502, 'AI response was not valid JSON');
  }
}

module.exports = {
  MAX_SCAN_IMAGES,
  MAX_TOTAL_IMAGE_CHARS,
  SYSTEM_PROMPT,
  trimPdfText,
  normalizeImages,
  normalizeItems,
  extractJsonObject,
};
