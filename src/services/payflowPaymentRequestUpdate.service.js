const ApiError = require('../utils/ApiError');
const { computePayflowAmounts } = require('../utils/payflowAmounts');
const { PayflowPaymentRequest } = require('../models/PayflowPaymentRequest.model');

const clean = (v) => (typeof v === 'string' ? v.trim() : v);

function normalizePerson(value) {
  if (!value || !(value.name || value.user)) return { user: null, name: '', email: '' };
  return { user: value.user || null, name: clean(value.name) || '', email: clean(value.email) || '' };
}

function normalizeBills(body) {
  return (Array.isArray(body.bills) ? body.bills : [])
    .filter((b) => b && clean(b.billNumber) && b.billDate)
    .map((b) => ({ billNumber: clean(b.billNumber), billDate: b.billDate }));
}

function normalizeAttachments(body) {
  return (Array.isArray(body.attachments) ? body.attachments : [])
    .filter((a) => a && a.url)
    .map((a) => ({ url: a.url, publicId: a.publicId || '', name: clean(a.name) || '' }));
}

function assertEditablePending(doc, scope = {}) {
  if (!doc) throw new ApiError(404, 'Payment request not found');
  if (
    scope.ownerId &&
    (doc.isDeleted || String(doc.requestedBy?._id || doc.requestedBy) !== String(scope.ownerId))
  ) {
    throw new ApiError(404, 'Payment request not found');
  }
  if (doc.isDeleted) {
    throw new ApiError(400, 'Restore the payment request from trash before editing it');
  }
  if (doc.status !== 'Pending') {
    throw new ApiError(400, 'Only pending payment requests can be edited');
  }
}

function buildUpdateFields(body) {
  const bills = normalizeBills(body);
  const attachments = normalizeAttachments(body);
  const { totalOutstanding, amount, balanceAmount } = computePayflowAmounts({
    totalOutstanding: body.totalOutstanding,
    amount: body.amount,
  });

  return {
    company: clean(body.company),
    branch: clean(body.branch) || '',
    vendor: clean(body.vendor),
    vendorAccountNumber: clean(body.vendorAccountNumber) || '',
    vendorIfsc: clean(body.vendorIfsc) || '',
    category: clean(body.category) || '',
    subcategory: clean(body.subcategory) || '',
    itemType: clean(body.itemType) || '',
    description: clean(body.description) || '',
    bills,
    billNumber: bills[0]?.billNumber || '',
    billDate: bills[0]?.billDate || null,
    attachments,
    totalOutstanding,
    balanceAmount,
    payAgainst: clean(body.payAgainst) || '',
    creditDays: body.creditDays === '' || body.creditDays == null ? null : Number(body.creditDays),
    bankName: clean(body.bankName) || '',
    paymentMode: clean(body.paymentMode) || '',
    amount,
    priority: body.priority || 'Medium',
    priceCheckBy: normalizePerson(body.priceCheckBy),
    quantityCheckedBy: normalizePerson(body.quantityCheckedBy),
    qualityCheckedBy: normalizePerson(body.qualityCheckedBy),
    purchaseOwner: normalizePerson(body.purchaseOwner),
    department: clean(body.department) || '',
    endUse: clean(body.endUse) || '',
    lpr: clean(body.lpr) || '',
    ioa: clean(body.ioa) || '',
    cpp: body.cpp === '' || body.cpp == null ? null : Number(body.cpp),
  };
}

async function updatePending(id, body, actor, scope = {}, getById) {
  const doc = await PayflowPaymentRequest.findById(id);
  assertEditablePending(doc, scope);

  Object.assign(doc, buildUpdateFields(body));
  doc.updatedBy = actor._id;
  doc.history.push({ from: 'Pending', to: 'Pending', remark: 'Request updated', by: actor._id });
  await doc.save();

  return getById ? getById(doc._id, scope) : doc;
}

module.exports = {
  assertEditablePending,
  buildUpdateFields,
  updatePending,
};
