const ExcelJS = require('exceljs');

const EXCEL_COLUMNS = [
  { key: 'srNo', width: 9 },
  { key: 'company', width: 14 },
  { key: 'vendor', width: 34 },
  { key: 'accountNo', width: 22 },
  { key: 'ifsc', width: 16 },
  { key: 'amount', width: 14 },
  { key: 'totalOutstanding', width: 14 },
  { key: 'description', width: 40 },
  { key: 'itemType', width: 16 },
  { key: 'creditDays', width: 14 },
  { key: 'department', width: 16 },
  { key: 'endUse', width: 16 },
  { key: 'payAgainst', width: 16 },
  { key: 'status', width: 12 },
  { key: 'requestedBy', width: 18 },
  { key: 'valueDate', width: 14 },
];

const EXCEL_HEADERS = [
  'SR NO',
  'COMP',
  'PARTY',
  'ACCOUNTNO',
  'IFSC',
  'AMOUNT',
  'Tota O/s',
  'DESCRIPION',
  'Item Type',
  'Credit Days',
  'Department',
  'End Use',
  'Pay Agst',
  'Status',
  'Requested by',
  'Value Date',
];

function formatDateDdMmYyyy(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`;
}

function formatPayAgainst(val) {
  return val ? String(val).replace(/_/g, ' ') : '';
}

function formatCreditDays(val) {
  if (val == null || val === '') return 'N/A';
  const num = Number(val);
  return Number.isFinite(num) ? `${num} days` : String(val);
}

function addSummaryAndHeaderRows(ws, { totalFund, totalPayments, netAvailable }) {
  const r1 = ws.addRow(['Total Fund', totalFund]);
  r1.getCell(1).font = { bold: true };
  r1.getCell(2).numFmt = '#,##0';

  const r2 = ws.addRow(['Total Payments', totalPayments]);
  r2.getCell(1).font = { bold: true };
  r2.getCell(2).numFmt = '#,##0';

  const r3 = ws.addRow(['Net Available', netAvailable]);
  r3.getCell(1).font = { bold: true };
  r3.getCell(2).numFmt = '#,##0';
  r3.getCell(2).font = { bold: true, color: { argb: netAvailable < 0 ? 'FFFF0000' : 'FF15803D' } };

  ws.addRow([]);

  const head = ws.addRow(EXCEL_HEADERS);
  head.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1D3BFF' } };
  });
}

function buildRowValues(r, idx, vendorMap) {
  const lookup = r.vendor ? vendorMap.get(r.vendor.trim().toUpperCase()) : null;
  const accountNo = r.vendorAccountNumber || lookup?.accountNumber || '';
  const ifsc = r.vendorIfsc || lookup?.ifscCode || '';

  return {
    srNo: idx + 1,
    company: r.company || '',
    vendor: r.vendor || '',
    accountNo: accountNo ? String(accountNo) : '',
    ifsc: ifsc ? String(ifsc) : '',
    amount: Number(r.amount) || 0,
    totalOutstanding: Number(r.totalOutstanding) || 0,
    description: r.description || '',
    itemType: r.itemType || '',
    creditDays: formatCreditDays(r.creditDays),
    department: r.department && r.department.trim() ? r.department.trim() : 'N/A',
    endUse: r.endUse && r.endUse.trim() ? r.endUse.trim() : 'N/A',
    payAgainst: formatPayAgainst(r.payAgainst),
    status: r.status || '',
    requestedBy: r.requestedBy?.name || 'N/A',
    valueDate: formatDateDdMmYyyy(r.requestDate || r.createdAt),
  };
}

async function buildPaymentsExcelBuffer({ rows, totalFund = 0, vendorMap = new Map() }) {
  const totalPayments = rows.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
  const netAvailable = totalFund - totalPayments;

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Payments');
  ws.columns = EXCEL_COLUMNS;

  addSummaryAndHeaderRows(ws, { totalFund, totalPayments, netAvailable });

  rows.forEach((r, idx) => {
    const row = ws.addRow(buildRowValues(r, idx, vendorMap));
    row.getCell('creditDays').alignment = { horizontal: 'center' };
  });

  return wb.xlsx.writeBuffer();
}

module.exports = {
  EXCEL_HEADERS,
  formatCreditDays,
  buildPaymentsExcelBuffer,
};
