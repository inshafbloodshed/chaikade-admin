import { test } from 'node:test';
import assert from 'node:assert/strict';
import { displayBranchStock, storedBranchStock } from './productStock.js';

test('product quantities come from their own branch stock, not ingredient stock', () => {
  const product = { id: 'tea', qty: 7 };
  const stock = { tea: { main: 4, east: 2 }, milk: { main: 100, east: 0 } };
  assert.equal(storedBranchStock(product, stock, 'main'), 4);
  assert.equal(storedBranchStock(product, stock, 'east'), 2);
});

test('missing branch stock is zero even when a legacy product quantity exists', () => {
  assert.equal(storedBranchStock({ id: 'tea', qty: 7 }, {}, 'main'), 0);
  assert.equal(storedBranchStock({ id: 'tea', qty: 7, branch_type: 'east' }, {}, 'main'), 0);
  assert.equal(storedBranchStock({ id: 'tea', qty: 7 }, {}, 'east'), 0);
  assert.equal(storedBranchStock({ id: 'milk', qty: 7, is_raw: true }, {}, 'main'), 0);
});

test('only cashier-managed recipes determine displayed product availability', () => {
  const product = { id: 'pudding' };
  const stock = { pudding: { main: 4 }, spoon: { main: 12 }, milk: { main: 0 } };
  const admin = { source: 'admin', raw_product_id: 'milk', qty_per_unit: 1 };
  const cashier = { source: 'cashier', raw_product_id: 'spoon', qty_per_unit: 2 };
  assert.equal(displayBranchStock(product, stock, 'main', [admin]), 4);
  assert.equal(displayBranchStock(product, stock, 'main', [admin, cashier]), 6);
  assert.equal(displayBranchStock(product, { ...stock, spoon: { main: 0 } }, 'main', [admin, cashier]), 0);
  assert.equal(displayBranchStock({ id: 'spoon', is_raw: true }, stock, 'main', [cashier]), 12);
});
