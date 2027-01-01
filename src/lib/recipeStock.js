export function recipesForBranch(rows, branch) {
  const grouped = {};
  for (const row of rows) {
    if (row.branch_type !== '*' && row.branch_type !== branch) continue;
    const id = String(row.trigger_product_id);
    if (!grouped[id]) grouped[id] = { global: [], branch: [] };
    grouped[id][row.branch_type === branch ? 'branch' : 'global'].push(row);
  }
  return Object.fromEntries(Object.entries(grouped).map(([id, rules]) => [
    id, rules.branch.length ? rules.branch : rules.global,
  ]));
}

export function combinedRecipesForBranch(rows, branch) {
  const grouped = {};
  for (const source of ['admin', 'cashier']) {
    const effective = recipesForBranch(rows.filter((row) => row.source === source), branch);
    for (const [productId, rules] of Object.entries(effective)) {
      if (!grouped[productId]) grouped[productId] = [];
      grouped[productId].push(...rules);
    }
  }
  return Object.fromEntries(Object.entries(grouped).map(([productId, rules]) => {
    const counts = new Map();
    rules.forEach((rule) => counts.set(String(rule.raw_product_id), (counts.get(String(rule.raw_product_id)) || 0) + 1));
    return [productId, rules.map((rule) => ({ ...rule, conflict: counts.get(String(rule.raw_product_id)) > 1 }))];
  }));
}

export function recipeAvailability(rules, stockById) {
  if (!rules?.length) return null;
  if (rules.some((rule) => rule.conflict)) return 0;
  return Math.max(0, Math.min(...rules.map((rule) => {
    const perItem = Number(rule.qty_per_unit);
    const stock = Number(stockById[String(rule.raw_product_id)] ?? 0);
    if (!Number.isFinite(perItem) || perItem <= 0 || !Number.isFinite(stock)) return 0;
    return Math.floor((stock + 1e-9) / perItem);
  })));
}
