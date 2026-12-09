const test = require('node:test');
const assert = require('node:assert/strict');
const { ADMIN_TYPES, USER_STATUS } = require('../config/constants');
const { buildPayflowUserOptionsFilter } = require('./payflowPaymentRequest.service');

test('buildPayflowUserOptionsFilter restricts dropdown users to active Super Admins and Payflow users', () => {
  const ids = ['507f1f77bcf86cd799439011', '507f1f77bcf86cd799439012'];
  const filter = buildPayflowUserOptionsFilter(ids);

  assert.equal(filter.status, USER_STATUS.ACTIVE);
  assert.deepEqual(filter.portalSource, { $nin: ['pnl', 'leadtrack'] });
  assert.deepEqual(filter.$or, [
    { adminType: ADMIN_TYPES.SUPER_ADMIN },
    { _id: { $in: ids } },
  ]);
});
