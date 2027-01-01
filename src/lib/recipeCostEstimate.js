import { recipesForBranch } from './recipeStock.js';

function pricePerStockUnit(price, purchaseUnit, stockUnit) {
  if (!purchaseUnit || !stockUnit || price == null || price === '') return null;
  const amount = Number(price);
  if (!Number.isFinite(amount) || amount < 0) return null;
  if (purchaseUnit === stockUnit) return amount;
  const sizes = { kg: 1000, g: 1, l: 1000, ml: 1 };
  const compatible = (['kg', 'g'].includes(purchaseUnit) && ['kg', 'g'].includes(stockUnit))
    || (['l', 'ml'].includes(purchaseUnit) && ['l', 'ml'].includes(stockUnit));
  return compatible ? amount * sizes[stockUnit] / sizes[purchaseUnit] : null;
}

export function calculateRecipeCostEstimate(orderItems, recipes, products, purchases, branch) {
  const effective = recipesForBranch(recipes, branch);
  const productsById = new Map(products.map((product) => [product.id, product]));
  const latestPrices = new Map();
  const sortedPurchases = [...purchases].sort((a, b) =>
    String(b.purchase_date || '').localeCompare(String(a.purchase_date || ''))
    || String(b.created_at || '').localeCompare(String(a.created_at || ''))
    || String(b.id).localeCompare(String(a.id))
  );
  for (const purchase of sortedPurchases) {
    const purchasePrices = new Map();
    for (const item of purchase.purchase_items || []) {
      if (!item.product_id || latestPrices.has(item.product_id)) continue;
      const previous = purchasePrices.get(item.product_id);
      if (previous && (previous.unit !== item.unit || String(previous.unit_price) !== String(item.unit_price))) {
        purchasePrices.set(item.product_id, { ...previous, ambiguous: true });
      } else if (!previous) purchasePrices.set(item.product_id, item);
    }
    for (const [id, item] of purchasePrices) {
      latestPrices.set(id, {
        ...item,
        purchaseDate: purchase.purchase_date,
        purchaseBranch: purchase.branch_type || 'main',
        grnNumber: purchase.grn_number,
      });
    }
  }

  const sales = new Map();
  for (const item of orderItems) {
    const key = item.product_id || `unlinked:${item.product_name}`;
    if (!sales.has(key)) sales.set(key, { id: item.product_id, name: item.product_name || 'Unknown product', quantity: 0 });
    const quantity = Number(item.qty);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new Error(`Invalid sold quantity for ${item.product_name || 'an order item'}.`);
    }
    sales.get(key).quantity += quantity;
  }

  let pricedTotal = 0;
  let incomplete = false;
  const rows = [...sales.values()].map((sale) => {
    const recipe = sale.id ? effective[sale.id] : null;
    if (!recipe?.length) {
      incomplete = true;
      return { ...sale, ingredients: [], total: null };
    }
    let total = 0;
    let complete = true;
    const ingredients = recipe.map((item) => {
      const material = productsById.get(item.raw_product_id);
      const purchase = latestPrices.get(item.raw_product_id);
      const unitPrice = purchase?.ambiguous ? null : pricePerStockUnit(purchase?.unit_price, purchase?.unit, material?.unit);
      const perProduct = Number(item.qty_per_unit);
      if (!Number.isFinite(perProduct) || perProduct <= 0) {
        throw new Error(`Invalid recipe quantity for ${sale.name}.`);
      }
      const quantity = perProduct * sale.quantity;
      const cost = unitPrice === null ? null : quantity * unitPrice;
      if (cost === null) {
        complete = false;
        incomplete = true;
      } else {
        total += cost;
        pricedTotal += cost;
      }
      return {
        id: item.raw_product_id,
        name: material?.name || 'Unknown material',
        unit: material?.unit || '',
        perProduct,
        quantity,
        unitPrice,
        cost,
        purchaseDate: purchase?.purchaseDate,
        purchaseBranch: purchase?.purchaseBranch,
        purchaseUnit: purchase?.unit,
        grnNumber: purchase?.grnNumber,
        ambiguousPrice: purchase?.ambiguous || false,
      };
    });
    return { ...sale, ingredients, total: complete ? total : null };
  });
  return { rows, pricedTotal, incomplete };
}
