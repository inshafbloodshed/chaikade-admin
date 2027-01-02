import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReportPdf, reportPdfFilename } from './reportPdf.js';

function sample(overrides = {}) {
  return {
    report: {
      revenue: 150, subtotal: 160, discount: 10, cogs: 40, grossProfit: 110,
      grossMarginPct: 73.3, orderCount: 2, itemCount: 4, cashAvailable: 45,
      remainingOpeningBalance: -20, salesAfterExpenses: 85, operatingExpenses: 65,
      pettyTotal: 20, materialExpenseTotal: 15, otherExpenseTotal: 25,
      wastageLoss: 5, totalExpenses: 105, netProfit: 45,
      paymentSales: { cash: 70, card: 30, online: 10, other: 40 },
      paymentBreakdown: { Cash: { count: 2, amount: 70 } },
      orderTypeBreakdown: { takeaway: { count: 2, amount: 70 }, dinein: { count: 0, amount: 0 } },
      topProducts: [{ name: 'Caramel pudding', qty: 4, revenue: 150, cogs: 40, profit: 110 }],
    },
    recipeCost: {
      incomplete: true,
      pricedTotal: 1.23,
      rows: [{
        name: 'Caramel pudding', quantity: 4, total: null,
        ingredients: [
          { name: 'Milk', perProduct: 0.25, quantity: 1, unit: 'l', unitPrice: 0.234567, cost: 1.23, grnNumber: 'GRN-1', purchaseDate: '2027-01-02', purchaseBranch: 'main' },
          { name: 'Sugar', perProduct: 0.1, quantity: 0.4, unit: 'kg', unitPrice: null, cost: null, purchaseUnit: 'pcs' },
        ],
      }],
    },
    recipeCostError: '',
    openingBalance: 20,
    isFranchiseAdmin: false,
    fromDate: '2027-01-01',
    toDate: '2027-01-02',
    currentPeriod: false,
    lastUpdated: new Date('2027-01-02T10:00:00Z'),
    ...overrides,
  };
}

test('PDF includes report totals, selected period, and incomplete recipe details', () => {
  const pdf = createReportPdf(sample());
  const text = pdf.output();
  assert.ok(text.startsWith('%PDF-'));
  for (const expected of [
    '2027-01-01 to 2027-01-02', 'Main Branch', 'Rs. 150.00', 'Rs. 45.00',
    'Caramel pudding', 'Incomplete estimate', 'Sugar', 'Unavailable',
    'Rs. 0.234567', 'GRN-1', 'Page 1 of',
  ]) assert.ok(text.includes(expected), `Missing PDF content: ${expected}`);
  assert.equal(reportPdfFilename('2027-01-01', '2027-01-02', false), 'profit-loss-2027-01-01-to-2027-01-02.pdf');
});

test('PDF distinguishes franchise scope and unavailable recipe estimates', () => {
  const pdf = createReportPdf(sample({
    isFranchiseAdmin: true,
    currentPeriod: true,
    recipeCost: null,
    recipeCostError: 'Unable to calculate recipe COGS: missing data',
  }));
  const text = pdf.output();
  assert.ok(text.includes('Current open period'));
  assert.ok(text.includes('Your branch'));
  assert.ok(text.includes('Unable to calculate recipe COGS: missing data'));
  assert.ok(!text.includes('Opening cash balance'));
  assert.equal(reportPdfFilename('2027-01-02', '2027-01-02', true), 'profit-loss-current-2027-01-02.pdf');
});

test('PDF paginates large recipe reports without omitting later items', () => {
  const recipeCost = {
    incomplete: false,
    pricedTotal: 80,
    rows: Array.from({ length: 80 }, (_, i) => ({
      name: `Product ${i}`, quantity: 1, total: 1,
      ingredients: [{ name: `Material ${i}`, perProduct: 1, quantity: 1, unit: 'pcs', unitPrice: 1, cost: 1 }],
    })),
  };
  const pdf = createReportPdf(sample({ recipeCost }));
  assert.ok(pdf.getNumberOfPages() > 5);
  assert.ok(pdf.output().includes('Material 79'));
});
