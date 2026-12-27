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

test('cash available deducts expenses, COGS, card sales and online sales from total sales', () => {
  const orders = [
    { payment_method: 'Cash', total: '1000' },
    { payment_method: null, total: 50 },
    { payment_method: 'Online', total: 300 },
    { payment_method: 'Card', total: 200 },
    { payment_method: 'Voucher', total: 75 },
  ];
  const { totalExpenses } = calculatePurchaseProfit(1625, [{ total_amount: 350.5 }], 75);
  assert.deepEqual(calculateCashAvailable(orders, totalExpenses), {
    paymentSales: { cash: 1050, online: 300, card: 200, other: 75 },
    cashAvailable: 699.5,
  });
  assert.equal(calculateCashAvailable([], 120).cashAvailable, -120);
});

test('opening balance increases estimated cash without changing profit', () => {
  const orders = [{ payment_method: 'Cash', total: 100 }, { payment_method: 'Card', total: 50 }];
  const profit = calculatePurchaseProfit(150, [{ total_amount: 40 }], 20);
  assert.equal(calculateCashAvailable(orders, profit.totalExpenses, 75.5).cashAvailable, 115.5);
  assert.equal(profit.netProfit, 90);
  assert.equal(calculateCashAvailable([], 120, 25).cashAvailable, -95);
});
