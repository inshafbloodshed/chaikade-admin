import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateRecipeCostEstimate } from './recipeCostEstimate.js';

test('estimates shared materials using latest GRN prices and branch recipe overrides', () => {
  const recipes = [
    { trigger_product_id: 'tea', raw_product_id: 'cup', branch_type: '*', qty_per_unit: 1 },
    { trigger_product_id: 'chai', raw_product_id: 'cup', branch_type: '*', qty_per_unit: 2 },
    { trigger_product_id: 'chai', raw_product_id: 'cup', branch_type: 'main', qty_per_unit: 1 },
    { trigger_product_id: 'chai', raw_product_id: 'milk', branch_type: 'main', qty_per_unit: 0.1 },
  ];
  const products = [{ id: 'cup', name: 'Cup', unit: 'pcs' }, { id: 'milk', name: 'Milk', unit: 'l' }];
  const purchases = [
    { id: '1', purchase_date: '2026-01-01', purchase_items: [{ product_id: 'cup', unit: 'pcs', unit_price: 8 }] },
    { id: '2', purchase_date: '2026-01-02', purchase_items: [{ product_id: 'cup', unit: 'pcs', unit_price: 10 }, { product_id: 'milk', unit: 'ml', unit_price: 0.4 }] },
  ];
  const result = calculateRecipeCostEstimate(
    [{ product_id: 'tea', product_name: 'Tea', qty: 10 }, { product_id: 'chai', product_name: 'Chai', qty: 5 }],
    recipes, products, purchases, 'main'
  );

  assert.equal(result.pricedTotal, 350);
  assert.equal(result.incomplete, false);
  assert.equal(result.rows[1].ingredients[1].unitPrice, 400);
  assert.equal(result.rows[1].total, 250);
});

test('marks missing recipes, prices and incompatible units as incomplete rather than zero', () => {
  const result = calculateRecipeCostEstimate(
    [{ product_id: 'tea', product_name: 'Tea', qty: 2 }, { product_name: 'Unlinked', qty: 1 }],
    [{ branch_type: '*', trigger_product_id: 'tea', raw_product_id: 'milk', qty_per_unit: 1 }],
    [{ id: 'milk', name: 'Milk', unit: 'l' }],
    [{ id: '1', purchase_date: '2026-01-01', purchase_items: [{ product_id: 'milk', unit: 'packet', unit_price: 4 }] }],
    'main'
  );
  assert.equal(result.incomplete, true);
  assert.equal(result.rows[0].ingredients[0].cost, null);
  assert.equal(result.rows[1].total, null);
});

test('accepts zero prices, and rejects invalid sold quantities', () => {
  const recipe = [{ branch_type: '*', trigger_product_id: 'tea', raw_product_id: 'cup', qty_per_unit: 1 }];
  const products = [{ id: 'cup', name: 'Cup', unit: 'pcs' }];
  const purchases = [{ id: '1', purchase_date: '2026-01-01', purchase_items: [{ product_id: 'cup', unit: 'pcs', unit_price: 0 }] }];
  const result = calculateRecipeCostEstimate([{ product_id: 'tea', qty: 1 }], recipe, products, purchases, 'main');
  assert.equal(result.incomplete, false);
  assert.equal(result.rows[0].total, 0);
  assert.throws(() => calculateRecipeCostEstimate([{ product_id: 'tea', qty: -1 }], recipe, products, purchases, 'main'), /Invalid sold quantity/);
});

test('does not choose an arbitrary price from conflicting lines in the latest GRN', () => {
  const result = calculateRecipeCostEstimate(
    [{ product_id: 'tea', product_name: 'Tea', qty: 1 }],
    [{ branch_type: '*', trigger_product_id: 'tea', raw_product_id: 'cup', qty_per_unit: 1 }],
    [{ id: 'cup', name: 'Cup', unit: 'pcs' }],
    [{ id: '1', purchase_date: '2026-01-01', purchase_items: [
      { product_id: 'cup', unit: 'pcs', unit_price: 10 },
      { product_id: 'cup', unit: 'pcs', unit_price: 12 },
    ] }],
    'main'
  );
  assert.equal(result.incomplete, true);
  assert.equal(result.rows[0].ingredients[0].ambiguousPrice, true);
  assert.equal(result.rows[0].total, null);
});
