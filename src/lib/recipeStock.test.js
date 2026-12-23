import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recipeAvailability, recipesForBranch } from './recipeStock.js';

test('branch recipes override global recipes without mixing branches', () => {
  const rows = [
    { trigger_product_id: 'tea', raw_product_id: 'milk', qty_per_unit: 2, branch_type: '*' },
    { trigger_product_id: 'tea', raw_product_id: 'water', qty_per_unit: 3, branch_type: 'east' },
    { trigger_product_id: 'tea', raw_product_id: 'milk', qty_per_unit: 5, branch_type: 'west' },
  ];
  assert.equal(recipeAvailability(recipesForBranch(rows, 'east').tea, { milk: 10, water: 10 }), 3);
  assert.equal(recipeAvailability(recipesForBranch(rows, 'main').tea, { milk: 10, water: 10 }), 5);
  assert.equal(recipeAvailability(recipesForBranch(rows, 'west').tea, { milk: 10, water: 10 }), 2);
});

test('availability uses the limiting ingredient and handles absent or invalid stock', () => {
  const rules = [
    { raw_product_id: 'a', qty_per_unit: 0.3 },
    { raw_product_id: 'b', qty_per_unit: 2 },
  ];
  assert.equal(recipeAvailability(rules, { a: 0.9, b: 5 }), 2);
  assert.equal(recipeAvailability(rules, { a: 0.9 }), 0);
  assert.equal(recipeAvailability([{ raw_product_id: 'a', qty_per_unit: 0 }], { a: 5 }), 0);
  assert.equal(recipeAvailability([], { a: 5 }), null);
});
