const { PayflowPaymentRequest } = require('../models/PayflowPaymentRequest.model');

const DEFAULT_HISTORY_LIMIT = 100;
const SCAN_DOC_LIMIT = 1000;

function dedupeDescriptions(rows = [], limit = DEFAULT_HISTORY_LIMIT) {
  const seen = new Set();
  const result = [];
  for (const row of rows) {
    const raw = typeof row === 'string' ? row : row?.description;
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
    if (result.length >= limit) break;
  }
  return result;
}

function buildDescriptionHistoryFilter(scope = {}) {
  const filter = {
    isDeleted: { $ne: true },
    description: { $type: 'string', $ne: '' },
  };
  if (scope.ownerId) filter.requestedBy = scope.ownerId;
  return filter;
}

async function listDescriptionHistory(scope = {}, { limit = DEFAULT_HISTORY_LIMIT } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || DEFAULT_HISTORY_LIMIT, 1), 200);
  const filter = buildDescriptionHistoryFilter(scope);
  const rows = await PayflowPaymentRequest.find(filter)
    .sort({ createdAt: -1 })
    .limit(SCAN_DOC_LIMIT)
    .select('description')
    .lean();
  return dedupeDescriptions(rows, safeLimit);
}

module.exports = {
  dedupeDescriptions,
  buildDescriptionHistoryFilter,
  listDescriptionHistory,
};
