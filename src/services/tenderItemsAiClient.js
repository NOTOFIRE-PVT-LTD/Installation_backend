const ApiError = require('../utils/ApiError');
const { SYSTEM_PROMPT, extractJsonObject } = require('./tenderItemsAiFormat');

// Stay well below Nginx's default 60s proxy_read_timeout on /ws-api/.
const TOTAL_AI_BUDGET_MS = 45_000;
const SCAN_AI_BUDGET_MS = 50_000;
const PER_ATTEMPT_TIMEOUT_MS = 18_000;
const SCAN_PER_ATTEMPT_TIMEOUT_MS = 30_000;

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
  const configured = String(configuredRaw || '').trim().replace(/^models\//, '');
  const ordered =
    configured && !SLOW_OR_UNSTABLE_GEMINI_MODELS.has(configured)
      ? [configured, ...FAST_GEMINI_MODELS, 'gemini-3.7-flash', 'gemini-3.6-flash']
      : [...FAST_GEMINI_MODELS, configured, 'gemini-3.7-flash'];
  return [...new Set(ordered)].filter((m) => m && !m.startsWith('gemini-2.5'));
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(100, timeoutMs));
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function buildUserInstructions(text, imageCount) {
  if (imageCount > 0 && text) {
    return `${SYSTEM_PROMPT}\n\nExtract all item rows from the attached scanned PDF page image(s) and the extracted text below.\n\nPDF TEXT:\n${text}`;
  }
  if (imageCount > 0) {
    return `${SYSTEM_PROMPT}\n\nThe uploaded PDF is a scanned document. Read all attached PDF page image(s) carefully (OCR) and extract every supply/work item row with Item Name, Quantity, and Amount.`;
  }
  return `${SYSTEM_PROMPT}\n\nPDF TEXT:\n${text}`;
}

function buildGeminiParts(text, images) {
  const parts = [{ text: buildUserInstructions(text, images.length) }];
  images.forEach((img) => {
    parts.push({ inlineData: { mimeType: img.mimeType, data: img.base64 } });
  });
  return parts;
}

function parseGeminiPayload(payload, response, model) {
  if (!response.ok) {
    const msg = payload?.error?.message || `Gemini request failed (${response.status})`;
    return { error: new ApiError(502, msg), fatal: response.status === 401 || response.status === 403 };
  }
  const content = (payload?.candidates?.[0]?.content?.parts || [])
    .filter((p) => p && typeof p.text === 'string' && !p.thought)
    .map((p) => p.text)
    .join('\n')
    .trim();
  if (!content) {
    const reason = payload?.candidates?.[0]?.finishReason || payload?.promptFeedback?.blockReason || 'empty';
    return { error: new ApiError(502, `Gemini returned an empty response (${model}: ${reason})`), fatal: false };
  }
  return { data: extractJsonObject(content) };
}

async function requestGeminiModel(model, parts, apiKey, timeoutMs) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const body = JSON.stringify({
    contents: [{ role: 'user', parts }],
    generationConfig: {
      temperature: 0.1,
      maxOutputTokens: 16384,
      responseMimeType: 'application/json',
    },
  });
  const response = await fetchWithTimeout(
    url,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body },
    timeoutMs
  );
  const payload = await response.json().catch(() => ({}));
  return parseGeminiPayload(payload, response, model);
}

function resolveGeminiAttemptError(err, model) {
  if (err?.name === 'AbortError') {
    return { error: new ApiError(504, `Gemini request timed out (${model})`), timedOut: true, fatal: false };
  }
  const error = err instanceof ApiError ? err : new ApiError(502, err?.message || `Gemini request failed (${model})`);
  const fatal = err instanceof ApiError && /API key|permission|unauthorized|forbidden/i.test(err.message);
  return { error, timedOut: false, fatal };
}

async function tryGeminiModel(model, parts, apiKey, timeoutMs) {
  try {
    return await requestGeminiModel(model, parts, apiKey, timeoutMs);
  } catch (err) {
    return resolveGeminiAttemptError(err, model);
  }
}

async function callGemini({ text = '', images = [] }, apiKey, opts = {}) {
  const hasImages = images.length > 0;
  const deadline = Date.now() + (opts.totalBudgetMs ?? (hasImages ? SCAN_AI_BUDGET_MS : TOTAL_AI_BUDGET_MS));
  const perAttemptMs = opts.perAttemptTimeoutMs ?? (hasImages ? SCAN_PER_ATTEMPT_TIMEOUT_MS : PER_ATTEMPT_TIMEOUT_MS);
  const modelsToTry = buildGeminiModelList(opts.configuredModel);
  const parts = buildGeminiParts(text, images);

  let lastError = null;
  let sawTimeout = false;
  for (let i = 0; i < modelsToTry.length; i += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0 || (i > 0 && remaining < 1000)) break;
    // eslint-disable-next-line no-await-in-loop
    const result = await tryGeminiModel(modelsToTry[i], parts, apiKey, Math.min(perAttemptMs, remaining));
    if (result.data) return result.data;
    if (result.timedOut) sawTimeout = true;
    lastError = result.error;
    if (result.fatal) throw result.error;
  }

  if (sawTimeout && (!lastError || lastError.statusCode === 504)) {
    throw new ApiError(504, 'AI PDF extraction timed out. Please try again.');
  }
  throw lastError || new ApiError(502, 'Gemini request failed');
}

function buildOpenAiUserContent(text, images) {
  if (!images.length) return `PDF TEXT:\n${text}`;
  const intro = text
    ? `Read the attached scanned PDF page image(s) and extracted text below, then extract all tender item rows.\n\nPDF TEXT:\n${text}`
    : 'The uploaded PDF is a scanned document. Read all attached PDF page image(s) carefully and extract every tender item row.';
  return [
    { type: 'text', text: intro },
    ...images.map((img) => ({
      type: 'image_url',
      image_url: { url: `data:${img.mimeType};base64,${img.base64}`, detail: 'high' },
    })),
  ];
}

async function requestOpenAi(body, apiKey, timeoutMs) {
  try {
    return await fetchWithTimeout(
      'https://api.openai.com/v1/chat/completions',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body),
      },
      timeoutMs
    );
  } catch (err) {
    if (err?.name === 'AbortError') throw new ApiError(504, 'AI PDF extraction timed out. Please try again.');
    throw new ApiError(502, err?.message || 'OpenAI request failed');
  }
}

async function callOpenAi({ text = '', images = [] }, apiKey, opts = {}) {
  const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
  const timeoutMs = opts.totalBudgetMs ?? (images.length > 0 ? SCAN_AI_BUDGET_MS : TOTAL_AI_BUDGET_MS);
  const body = {
    model,
    temperature: 0.1,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: buildOpenAiUserContent(text, images) },
    ],
  };

  const response = await requestOpenAi(body, apiKey, timeoutMs);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new ApiError(502, payload?.error?.message || `OpenAI request failed (${response.status})`);
  }
  return extractJsonObject(payload?.choices?.[0]?.message?.content || '');
}

module.exports = {
  buildGeminiModelList,
  callGemini,
  callOpenAi,
};
