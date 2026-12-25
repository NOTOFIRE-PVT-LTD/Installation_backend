const test = require('node:test');
const assert = require('node:assert/strict');
const { PayflowPaymentRequest } = require('../models/PayflowPaymentRequest.model');
const { assertEditablePending, updatePending } = require('./payflowPaymentRequestUpdate.service');

const ID = '65f000000000000000000101';
const OWNER_ID = '65f000000000000000000201';
const OTHER_ID = '65f000000000000000000202';

function makeDoc(overrides = {}) {
  return {
    _id: ID,
    srNo: 4418,
    status: 'Pending',
    isDeleted: false,
    requestedBy: OWNER_ID,
    company: 'NOTO',
    branch: 'UP',
    vendor: 'OLD VENDOR',
    amount: 1000,
    totalOutstanding: 5000,
    balanceAmount: 4000,
    history: [],
    saved: false,
    async save() {
      this.saved = true;
    },
    ...overrides,
  };
}

test('assertEditablePending allows only active Pending requests and enforces owner scope', () => {
  assert.doesNotThrow(() => assertEditablePending(makeDoc(), {}));
  assert.doesNotThrow(() => assertEditablePending(makeDoc(), { ownerId: OWNER_ID }));
  assert.throws(() => assertEditablePending(null), /not found/i);
  assert.throws(() => assertEditablePending(makeDoc(), { ownerId: OTHER_ID }), /not found/i);
  assert.throws(() => assertEditablePending(makeDoc({ isDeleted: true })), /trash/i);
  assert.throws(() => assertEditablePending(makeDoc({ status: 'Approved' })), /Only pending/i);
  assert.throws(() => assertEditablePending(makeDoc({ status: 'Processed' })), /Only pending/i);
  assert.throws(() => assertEditablePending(makeDoc({ status: 'Rejected' })), /Only pending/i);
});

test('updatePending updates fields, recalculates balance, and appends history', async () => {
  const originalFindById = PayflowPaymentRequest.findById;
  const doc = makeDoc();
  PayflowPaymentRequest.findById = async () => doc;

  try {
    const updated = await updatePending(
      ID,
      {
        company: 'ATCL',
        branch: 'UK',
        vendor: 'NEW VENDOR',
        category: 'COPPER',
        subcategory: 'WIRE',
        itemType: 'Raw Materials',
        bankName: 'HDFC Bank',
        paymentMode: 'NEFT',
        payAgainst: 'Tax Invoice',
        creditDays: 45,
        priority: 'High',
        totalOutstanding: 5600,
        amount: 45000,
        description: 'Updated description',
        priceCheckBy: { user: OWNER_ID, name: 'Daya RND', email: 'daya@example.com' },
        bills: [{ billNumber: 'INV-99', billDate: '2026-12-09' }],
        attachments: [{ url: 'https://cdn.example.com/a.pdf', publicId: 'p1', name: 'a.pdf' }],
      },
      { _id: OWNER_ID },
      { ownerId: OWNER_ID },
    );

    assert.equal(updated.saved, true);
    assert.equal(updated.company, 'ATCL');
    assert.equal(updated.branch, 'UK');
    assert.equal(updated.vendor, 'NEW VENDOR');
    assert.equal(updated.creditDays, 45);
    assert.equal(updated.totalOutstanding, 5600);
    assert.equal(updated.amount, 45000);
    assert.equal(updated.balanceAmount, -39400);
    assert.equal(updated.billNumber, 'INV-99');
    assert.equal(updated.attachments.length, 1);
    assert.equal(updated.history.length, 1);
    assert.equal(updated.history[0].remark, 'Request updated');
  } finally {
    PayflowPaymentRequest.findById = originalFindById;
  }
});
