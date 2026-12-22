const test = require('node:test');
const assert = require('node:assert/strict');
const {
  dedupeDescriptions,
  buildDescriptionHistoryFilter,
} = require('./payflowDescriptionHistory.service');

test('dedupeDescriptions trims, preserves newest-first order, deduplicates case-insensitively, and caps limit', () => {
  const rows = [
    { description: '  COURIER CHARGES  ' },
    { description: '' },
    { description: 'ATC GST AUDIT FY 23-24 - Professional Fees' },
    { description: 'courier charges' },
    { description: 'RAW MATERIAL PVC' },
  ];
  assert.deepEqual(dedupeDescriptions(rows, 10), [
    'COURIER CHARGES',
    'ATC GST AUDIT FY 23-24 - Professional Fees',
    'RAW MATERIAL PVC',
  ]);
  assert.deepEqual(dedupeDescriptions(rows, 2), [
    'COURIER CHARGES',
    'ATC GST AUDIT FY 23-24 - Professional Fees',
  ]);
});

test('buildDescriptionHistoryFilter excludes deleted rows and scopes non-admin users to own requests', () => {
  const adminFilter = buildDescriptionHistoryFilter({});
  assert.deepEqual(adminFilter, {
    isDeleted: { $ne: true },
    description: { $type: 'string', $ne: '' },
  });

  const userFilter = buildDescriptionHistoryFilter({ ownerId: 'user-123' });
  assert.equal(userFilter.requestedBy, 'user-123');
});
