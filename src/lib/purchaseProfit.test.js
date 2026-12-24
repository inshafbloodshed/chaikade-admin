import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchAllRows } from './fetchAllRows.js';
import { calculatePurchaseProfit } from './purchaseProfit.js';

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
