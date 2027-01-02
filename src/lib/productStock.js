import { recipeAvailability } from './recipeStock.js';

export function storedBranchStock(product, stockByProduct, branch) {
  return Number(stockByProduct[product.id]?.[branch] ?? 0);
}

export function displayBranchStock(product, stockByProduct, branch, rules = []) {
  const cashierRules = product.is_raw ? [] : rules.filter((rule) => rule.source === 'cashier');
  if (!cashierRules.length) return storedBranchStock(product, stockByProduct, branch);
  const materials = Object.fromEntries(cashierRules.map((rule) => [
    String(rule.raw_product_id), Number(stockByProduct[rule.raw_product_id]?.[branch] ?? 0),
  ]));
  return recipeAvailability(cashierRules.map((rule) => ({ ...rule, conflict: false })), materials);
}
