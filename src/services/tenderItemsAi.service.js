const ApiError = require('../utils/ApiError');

const MAX_TEXT_CHARS = 120_000;
// Stay well below Nginx's default 60s proxy_read_timeout on /ws-api/.
const TOTAL_AI_BUDGET_MS = 45_000;
const PER_ATTEMPT_TIMEOUT_MS = 18_000;

const FAST_GEMINI_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-flash-lite-latest',
  'gemini-3.1-flash-lite',
];
// Models observed hanging >60s or returning frequent 503s on large tender payloads.
const SLOW_OR_UNSTABLE_GEMINI_MODELS = new Set([
  'gemini-3.6-flash',
  'gemini-3.8-flash',
  'gemini-3.5-flash',
  'gemini-3.7-flash',
]);

function buildGeminiModelList(configuredRaw = process.env.GEMINI_MODEL) {
  const configured = String(configuredRaw || '')
    .trim()
    .replace(/^models\//, '');
  const ordered =
    configured && !SLOW_OR_UNSTABLE_GEMINI_MODELS.has(configured)
      ? [configured, ...FAST_GEMINI_MODELS, 'gemini-3.7-flash', 'gemini-3.6-flash']
      : [...FAST_GEMINI_MODELS, configured, 'gemini-3.7-flash'];
  return [...new Set(ordered)].filter((m) => m && !m.startsWith('gemini-2.5'));
}

function trimPdfText(text) {
  const raw = String(text || '').replace(/\u0000/g, '').trim();
  if (!raw) throw new ApiError(400, 'PDF text is empty');
  if (raw.length <= MAX_TEXT_CHARS) return raw;

  // Prefer keeping pages with table columns (" | ") or item/LOA keywords when a tender PDF is huge.
  const pageChunks = raw.split(/(?=^--- Page \d+ ---$)/m).filter(Boolean);
  if (pageChunks.length > 1) {
    const scored = pageChunks.map((chunk, idx) => {
      const pipeCount = (chunk.match(/\|/g) || []).length;
      const hasItemHints = /\b(item|qty|quantity|amount|bid|advt|schedule|loa|acceptance)\b/i.test(chunk);
      const score = pipeCount * 3 + (hasItemHints ? 10 : 0) + (idx === 0 ? 20 : 0);
      return { idx, chunk, score };
    });
    const picked = new Set();
    let total = 0;
    for (const entry of [...scored].sort((a, b) => b.score - a.score || a.idx - b.idx)) {
      if (total + entry.chunk.length + 2 > MAX_TEXT_CHARS) continue;
      picked.add(entry.idx);
      total += entry.chunk.length + 2;
    }
    if (picked.size > 0) {
      const merged = scored
        .filter((e) => picked.has(e.idx))
        .map((e) => e.chunk.trim())
        .join('\n\n');
      if (merged.length > 0) return `${merged}\n\n[Truncated non-item pages for length]`;
    }
  }

  return `${raw.slice(0, MAX_TEXT_CHARS)}\n\n[Truncated for length]`;
}

function shortenItemName(name) {
  let text = String(name || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';

  text = text.replace(/^(?:supply|providing|installation|erection)\s+of\s+/i, '').trim();
  text = text.split(/\s+with the following\b/i)[0];
  text = text.split(/\s+having the following\b/i)[0];
  text = text.split(/\s+as per\b/i)[0];
  text = text.split(/\s+confirming to\b/i)[0];
  text = text.split(/\s+conforming to\b/i)[0];
  text = text.split(/\s+\d+\.\s+/)[0]; // cut before numbered specs "1. Frequency…"
  text = text.replace(/[.;,:]+$/g, '').trim();

  // Keep a concise label; prefer first clause if still very long.
  if (text.length > 72) {
    const clause = text.split(/\s+-\s+|\s+–\s+/)[0].trim();
    text = clause.length >= 8 && clause.length < text.length ? clause : text.slice(0, 72).trim();
  }

  return text;
}

function normalizeItems(items) {
  if (!Array.isArray(items)) return [];
  return items
    .map((item) => {
      const itemName = shortenItemName(item?.itemName || item?.name || item?.description);
      if (!itemName) return null;

      const quantityRaw = item?.quantity ?? item?.qty ?? item?.itemQty;
      const amountRaw = item?.amount ?? item?.bidAmount ?? item?.advtValue ?? item?.value;

      const quantity =
        quantityRaw === null || quantityRaw === undefined || quantityRaw === ''
          ? null
          : Number(String(quantityRaw).replace(/,/g, ''));
      const amount =
        amountRaw === null || amountRaw === undefined || amountRaw === ''
          ? null
          : Number(String(amountRaw).replace(/,/g, ''));

      return {
        itemName,
        quantity: Number.isFinite(quantity) ? quantity : null,
        amount: Number.isFinite(amount) ? Math.round(amount * 100) / 100 : null,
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

const SYSTEM_PROMPT = `You extract line items from Indian railway / government tender or LOA PDF text.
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
- Do not invent items that are not in the text.
- Keep duplicate product rows if the PDF lists them separately (do not merge).`;

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(100, timeoutMs));
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function callGemini(text, apiKey, opts = {}) {
  const totalBudgetMs = opts.totalBudgetMs ?? TOTAL_AI_BUDGET_MS;
  const perAttemptMs = opts.perAttemptTimeoutMs ?? PER_ATTEMPT_TIMEOUT_MS;
  const deadline = Date.now() + totalBudgetMs;
  const modelsToTry = buildGeminiModelList(opts.configuredModel);

  let lastError = null;
  let sawTimeout = false;

  for (let i = 0; i < modelsToTry.length; i += 1) {
    const model = modelsToTry[i];
    const remaining = deadline - Date.now();
    if (remaining <= 0 || (i > 0 && remaining < 1000)) break;

    const attemptTimeout = Math.min(perAttemptMs, remaining);
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const response = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [{ text: `${SYSTEM_PROMPT}\n\nPDF TEXT:\n${text}` }],
              },
            ],
            generationConfig: {
              temperature: 0.1,
              maxOutputTokens: 16384,
              responseMimeType: 'application/json',
            },
          }),
        },
        attemptTimeout
      );

      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const msg = payload?.error?.message || `Gemini request failed (${response.status})`;
        if (response.status === 401 || response.status === 403) {
          throw new ApiError(502, msg);
        }
        lastError = new ApiError(502, msg);
        continue;
      }

      const parts = payload?.candidates?.[0]?.content?.parts || [];
      const content = parts
        .filter((p) => p && typeof p.text === 'string' && !p.thought)
        .map((p) => p.text)
        .join('\n')
        .trim();
      if (!content) {
        const reason = payload?.candidates?.[0]?.finishReason || payload?.promptFeedback?.blockReason || 'empty';
        lastError = new ApiError(502, `Gemini returned an empty response (${model}: ${reason})`);
        continue;
      }
      return extractJsonObject(content);
    } catch (err) {
      if (err?.name === 'AbortError') {
        sawTimeout = true;
        lastError = new ApiError(504, `Gemini request timed out (${model})`);
      } else {
        lastError = err instanceof ApiError ? err : new ApiError(502, err?.message || `Gemini request failed (${model})`);
        if (err instanceof ApiError && /API key|permission|unauthorized|forbidden/i.test(err.message)) {
          throw err;
        }
      }
      continue;
    }
  }

  if (sawTimeout && (!lastError || lastError.statusCode === 504)) {
    throw new ApiError(504, 'AI PDF extraction timed out. Please try again.');
  }
  throw lastError || new ApiError(502, 'Gemini request failed');
}

async function callOpenAi(text, apiKey, opts = {}) {
  const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
  const timeoutMs = opts.totalBudgetMs ?? TOTAL_AI_BUDGET_MS;
  let response;
  try {
    response = await fetchWithTimeout(
      'https://api.openai.com/v1/chat/completions',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.1,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: `PDF TEXT:\n${text}` },
          ],
        }),
      },
      timeoutMs
    );
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new ApiError(504, 'AI PDF extraction timed out. Please try again.');
    }
    throw new ApiError(502, err?.message || 'OpenAI request failed');
  }

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = payload?.error?.message || `OpenAI request failed (${response.status})`;
    throw new ApiError(502, message);
  }

  return extractJsonObject(payload?.choices?.[0]?.message?.content || '');
}

/**
 * Uses Gemini (preferred) or OpenAI to turn tender PDF plain text into item rows.
 */
async function parseTenderItemsWithAi(pdfText, opts = {}) {
  const text = trimPdfText(pdfText);
  const geminiKey = String(process.env.GEMINI_API_KEY || '').trim();
  const openAiKey = String(process.env.OPENAI_API_KEY || '').trim();

  if (!geminiKey && !openAiKey) {
    throw new ApiError(
      503,
      'AI parsing is not configured. Add GEMINI_API_KEY or OPENAI_API_KEY to the Backend .env file.'
    );
  }

  const parsed = geminiKey ? await callGemini(text, geminiKey, opts) : await callOpenAi(text, openAiKey, opts);
  const items = normalizeItems(parsed.items);
  if (!items.length) {
    throw new ApiError(400, 'AI could not find any item rows in that PDF.');
  }

  return {
    items,
    amountUnit: String(parsed.amountUnit || '').toLowerCase().includes('crore')
      ? 'crore'
      : String(parsed.amountUnit || '').toLowerCase().includes('lakh')
        ? 'lakh'
        : '',
    provider: geminiKey ? 'gemini' : 'openai',
    notes: String(parsed.notes || '').trim(),
  };
}

module.exports = {
  parseTenderItemsWithAi,
  buildGeminiModelList,
  trimPdfText,
};