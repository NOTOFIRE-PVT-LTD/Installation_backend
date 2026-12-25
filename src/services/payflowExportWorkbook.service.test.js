const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const {
  EXCEL_HEADERS,
  formatCreditDays,
  buildPaymentsExcelBuffer,
} = require('./payflowExportWorkbook.service');

test('EXCEL_HEADERS replaces Urgency with Credit Days', () => {
  assert.equal(EXCEL_HEADERS.includes('Urgency'), false);
  assert.equal(EXCEL_HEADERS[9], 'Credit Days');
  assert.equal(formatCreditDays(30), '30 days');
  assert.equal(formatCreditDays(null), 'N/A');
  assert.equal(formatCreditDays(''), 'N/A');
});

test('buildPaymentsExcelBuffer writes Credit Days column values and summary block without Urgency', async () => {
  const buffer = await buildPaymentsExcelBuffer({
    totalFund: 200000,
    rows: [
      {
        company: 'ATCL',
        vendor: 'ABC TRADERS',
        vendorAccountNumber: '1234567890',
        vendorIfsc: 'HDFC0001234',
        amount: 50000,
        totalOutstanding: 50000,
        description: 'COURIER CHARGES',
        itemType: 'Service',
        priority: 'High',
        creditDays: 30,
        department: 'Ops',
        endUse: 'Dispatch',
        payAgainst: 'Tax Invoice',
        status: 'Pending',
        requestedBy: { name: 'Daya RND' },
        requestDate: '2026-12-25T00:00:00.000Z',
      },
      {
        company: 'VCON',
        vendor: 'XYZ SUPPLIERS',
        amount: 25000,
        creditDays: null,
        status: 'Approved',
      },
    ],
  });

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.getWorksheet('Payments');

  assert.equal(ws.getRow(1).getCell(2).value, 200000);
  assert.equal(ws.getRow(2).getCell(2).value, 75000);
  assert.equal(ws.getRow(3).getCell(2).value, 125000);
  assert.equal(ws.getRow(5).getCell(10).value, 'Credit Days');
  assert.equal(ws.getRow(6).getCell(10).value, '30 days');
  assert.equal(ws.getRow(7).getCell(10).value, 'N/A');
});
