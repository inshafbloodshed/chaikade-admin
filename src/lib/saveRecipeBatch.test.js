import { test } from 'node:test';
import assert from 'node:assert/strict';
import { removeSavedRecipeIngredient, saveRecipeBatch } from './saveRecipeBatch.js';

test('saves each product and its ingredients to the selected scope', async () => {
  const calls = [];
  const client = {
    rpc: async (name, args) => {
      calls.push({ name, args });
      return { error: null };
    },
  };
  const products = [
    { id: 'tea', name: 'Tea', ingredients: [{ ingredient_id: 'milk', quantity: '0.125' }] },
    { id: 'coffee', name: 'Coffee', ingredients: [{ ingredient_id: 'beans', quantity: '2' }] },
  ];

  const result = await saveRecipeBatch(client, 'main', products);

  assert.deepEqual(result.savedProducts, products);
  assert.equal(result.error, null);
  assert.deepEqual(calls, [
    { name: 'save_admin_product_recipe', args: { p_branch_type: 'main', p_product_id: 'tea', p_ingredients: [{ ingredient_id: 'milk', quantity: 0.125 }] } },
    { name: 'save_admin_product_recipe', args: { p_branch_type: 'main', p_product_id: 'coffee', p_ingredients: [{ ingredient_id: 'beans', quantity: 2 }] } },
  ]);
});

test('reports partial saves and stops when a recipe fails', async () => {
  const failure = new Error('Database unavailable');
  let calls = 0;
  const client = {
    rpc: async () => {
      calls += 1;
      if (calls === 2) throw failure;
      return { error: null };
    },
  };
  const products = ['tea', 'coffee', 'juice'].map((id) => ({ id, name: id, ingredients: [] }));

  const result = await saveRecipeBatch(client, '*', products);

  assert.deepEqual(result.savedProducts, [products[0]]);
  assert.equal(result.failedProduct, products[1]);
  assert.equal(result.error, failure);
  assert.equal(calls, 2);
});

test('reports database errors returned by Supabase', async () => {
  const failure = { message: 'Not authorized' };
  const product = { id: 'tea', name: 'Tea', ingredients: [] };
  const result = await saveRecipeBatch({ rpc: async () => ({ error: failure }) }, '*', [product]);

  assert.deepEqual(result.savedProducts, []);
  assert.equal(result.failedProduct, product);
  assert.equal(result.error, failure);
});

test('removing a saved material preserves the other materials and their quantities', async () => {
  const calls = [];
  const client = { rpc: async (name, args) => { calls.push({ name, args }); return { error: null }; } };
  const product = { id: 'tea', name: 'Tea' };
  const recipe = [
    { raw_product_id: 'milk', qty_per_unit: '0.125' },
    { raw_product_id: 'water', qty_per_unit: 0.5 },
  ];

  const result = await removeSavedRecipeIngredient(client, 'main', product, recipe, 'milk');

  assert.equal(result.error, null);
  assert.deepEqual(calls, [{
    name: 'save_admin_product_recipe',
    args: { p_branch_type: 'main', p_product_id: 'tea', p_ingredients: [{ ingredient_id: 'water', quantity: 0.5 }] },
  }]);
  assert.equal(recipe.length, 2);
});

test('reports an error when removing a saved material fails', async () => {
  const failure = { message: 'Not authorized' };
  const result = await removeSavedRecipeIngredient(
    { rpc: async () => ({ error: failure }) },
    '*',
    { id: 'tea', name: 'Tea' },
    [{ raw_product_id: 'milk', qty_per_unit: 1 }, { raw_product_id: 'water', qty_per_unit: 2 }],
    'milk'
  );

  assert.equal(result.error, failure);
  assert.deepEqual(result.savedProducts, []);
});
