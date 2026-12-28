import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchAllRows } from './fetchAllRows.js';
import { calculateCashAvailable, calculatePurchaseProfit } from './purchaseProfit.js';

test('deducts all selected GRN totals once from sales and keeps operating expenses separate', () => {
  assert.deepEqual(calculatePurchaseProfit(1000, [
    { total_amount: '200.50' },
    { total_amount: 150 },
  ], 75), {
    cogs: 350.5,
    grossProfit: 649.5,
    totalExpenses: 425.5,
    netProfit: 574.5,
  });
});

test('includes purchases even without sales and handles periods without purchases', () => {
  assert.deepEqual(calculatePurchaseProfit(0, [{ total_amount: 120 }], 10), {
    cogs: 120,
    grossProfit: -120,
    totalExpenses: 130,
    netProfit: -130,
  });
  assert.deepEqual(calculatePurchaseProfit(100, [], 10), {
    cogs: 0,
    grossProfit: 100,
    totalExpenses: 10,
    netProfit: 90,
  });
});

test('includes GRNs beyond the first database page', async () => {
  const rows = Array.from({ length: 1001 }, () => ({ total_amount: 1 }));
  const purchases = await fetchAllRows(() => ({
    range: async (start, end) => ({ data: rows.slice(start, end + 1), error: null }),
  }));
  assert.equal(calculatePurchaseProfit(1500, purchases, 0).grossProfit, 499);
});

test('cash in drawer deducts GRNs from opening cash and expenses and non-cash payments from sales', () => {
  const orders = [
    { payment_method: 'Cash', total: '1000' },
    { payment_method: null, total: 50 },
    { payment_method: 'Online', total: 300 },
    { payment_method: 'Card', total: 200 },
    { payment_method: 'Voucher', total: 75 },
  ];
  assert.deepEqual(calculateCashAvailable(orders, 75, 350.5, 500), {
    paymentSales: { cash: 1050, online: 300, card: 200, other: 75 },
    remainingOpeningBalance: 149.5,
    salesAfterExpenses: 1550,
    cashAvailable: 1199.5,
  });
});

test('GRNs reduce opening cash before sales and may exceed the opening amount', () => {
  assert.deepEqual(calculateCashAvailable([], 0, 120, 100), {
    paymentSales: { cash: 0, online: 0, card: 0, other: 0 },
    remainingOpeningBalance: -20,
    salesAfterExpenses: 0,
    cashAvailable: -20,
  });
  assert.equal(calculateCashAvailable([], 20, 0, 100).cashAvailable, 80);
});

test('opening balance increases estimated cash without changing profit', () => {
  const orders = [{ payment_method: 'Cash', total: 100 }, { payment_method: 'Card', total: 50 }];
  const profit = calculatePurchaseProfit(150, [{ total_amount: 40 }], 20);
  assert.equal(calculateCashAvailable(orders, 20, profit.cogs, 75.5).cashAvailable, 115.5);
  assert.equal(profit.netProfit, 90);
  assert.equal(calculateCashAvailable([], 20, 100, 25).cashAvailable, -95);
});
