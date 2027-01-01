export async function saveRecipeBatch(client, scope, products) {
  const savedProducts = [];

  for (const product of products) {
    try {
      const { error } = await client.rpc('save_admin_product_recipe', {
        p_branch_type: scope,
        p_product_id: product.id,
        p_ingredients: product.ingredients.map((item) => ({
          ingredient_id: item.ingredient_id,
          quantity: Number(item.quantity),
        })),
      });
      if (error) throw error;
      savedProducts.push(product);
    } catch (error) {
      return { savedProducts, failedProduct: product, error };
    }
  }

  return { savedProducts, failedProduct: null, error: null };
}

export function removeSavedRecipeIngredient(client, scope, product, recipe, ingredientId) {
  return saveRecipeBatch(client, scope, [{
    id: product.id,
    name: product.name,
    ingredients: recipe
      .filter((item) => item.raw_product_id !== ingredientId)
      .map((item) => ({ ingredient_id: item.raw_product_id, quantity: item.qty_per_unit })),
  }]);
}
