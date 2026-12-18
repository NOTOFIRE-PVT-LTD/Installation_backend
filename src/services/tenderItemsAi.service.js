const ApiError = require('../utils/ApiError');
const { trimPdfText, normalizeImages, normalizeItems } = require('./tenderItemsAiFormat');
const { buildGeminiModelList, callGemini, callOpenAi } = require('./tenderItemsAiClient');

function parseTenderInput(input) {
  const isTextOnly = typeof input === 'string';
  const rawText = isTextOnly ? input : input?.text;
  const images = normalizeImages(isTextOnly ? [] : input?.images);
  const text = trimPdfText(rawText, { allowEmpty: images.length > 0 });

  if (!text && !images.length) {
    throw new ApiError(400, 'PDF text or scanned page images are required');
  }
  return { text, images };
}

function resolveAmountUnit(rawUnit) {
  const lower = String(rawUnit || '').toLowerCase();
  if (lower.includes('crore')) return 'crore';
  if (lower.includes('lakh')) return 'lakh';
  return '';
}

/**
 * Uses Gemini (preferred) or OpenAI to turn tender PDF text and/or scanned page images into item rows.
 */
async function parseTenderItemsWithAi(input, opts = {}) {
  const payload = parseTenderInput(input);
  const geminiKey = String(process.env.GEMINI_API_KEY || '').trim();
  const openAiKey = String(process.env.OPENAI_API_KEY || '').trim();

  if (!geminiKey && !openAiKey) {
    throw new ApiError(
      503,
      'AI parsing is not configured. Add GEMINI_API_KEY or OPENAI_API_KEY to the Backend .env file.'
    );
  }

  const parsed = geminiKey
    ? await callGemini(payload, geminiKey, opts)
    : await callOpenAi(payload, openAiKey, opts);

  const items = normalizeItems(parsed.items);
  if (!items.length) {
    throw new ApiError(400, 'AI could not find any item rows in that PDF.');
  }

  return {
    items,
    amountUnit: resolveAmountUnit(parsed.amountUnit),
    provider: geminiKey ? 'gemini' : 'openai',
    usedOcr: payload.images.length > 0,
    notes: String(parsed.notes || '').trim(),
  };
}

module.exports = {
  parseTenderItemsWithAi,
  buildGeminiModelList,
  trimPdfText,
  normalizeImages,
};
