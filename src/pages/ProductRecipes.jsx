import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import { getProfile } from '../lib/auth';
import { saveRecipeBatch } from '../lib/saveRecipeBatch';
import AdminSidebar from '../components/AdminSidebar';
import './ProductRecipes.css';

const EMPTY_INGREDIENT = { ingredient_id: '', quantity: '' };

export default function ProductRecipes({ initialProductId = null, embedded = false, onClose, onChange }) {
  const [products, setProducts] = useState([]);
  const [profile, setProfile] = useState(null);
  const [branches, setBranches] = useState([{ key: '*', label: 'All branches' }, { key: 'main', label: 'Main Branch' }]);
  const [recipes, setRecipes] = useState([]);
  const [usage, setUsage] = useState([]);
  const [branchLabels, setBranchLabels] = useState({ main: 'Main Branch' });
  const [scope, setScope] = useState('*');
  const [selectedProductIds, setSelectedProductIds] = useState(
    () => initialProductId ? [initialProductId] : []
  );
  const [productToAdd, setProductToAdd] = useState('');
  const [drafts, setDrafts] = useState({});
  const [activeTab, setActiveTab] = useState('recipes');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const isFranchiseAdmin = profile?.role === 'franchise_admin';
  const franchiseBranch = profile?.branch;
  const sellableProducts = useMemo(
    () => products.filter((product) => (
      !product.is_raw
      && (!isFranchiseAdmin || ['main', franchiseBranch].includes(product.branch_type || 'main'))
    )),
    [products, isFranchiseAdmin, franchiseBranch]
  );
  const rawMaterials = useMemo(
    () => products.filter((product) => (
      product.is_raw
      && (!isFranchiseAdmin || ['main', franchiseBranch].includes(product.branch_type || 'main'))
    )),
    [products, isFranchiseAdmin, franchiseBranch]
  );
  const availableProductsToAdd = sellableProducts.filter(
    (product) => !selectedProductIds.includes(product.id)
  );
  const productIdToAdd = productToAdd && availableProductsToAdd.some((product) => product.id === productToAdd)
    ? productToAdd
    : availableProductsToAdd[0]?.id || '';
  const selectedProducts = selectedProductIds
    .map((id) => sellableProducts.find((product) => product.id === id))
    .filter(Boolean);

  const loadData = useCallback(async () => {
    try {
      const profile = await getProfile(true);
      if (!['admin', 'franchise_admin'].includes(profile?.role)) {
        throw new Error('Only admins and franchise admins can manage product recipes.');
      }
      const isFranchiseAdmin = profile.role === 'franchise_admin';
      setProfile(profile);

      const [
        { data: productRows, error: productError },
        { data: branchRows, error: branchError },
        { data: cashierRows, error: cashierError },
        { data: recipeRows, error: recipeError },
        { data: usageRows, error: usageError },
      ] = await Promise.all([
        supabase.from('products').select('id, name, category, is_raw, unit, branch_type').order('name'),
        supabase.from('franchise_branches').select('branch_key, display_name').eq('active', true),
        isFranchiseAdmin
          ? Promise.resolve({ data: [], error: null })
          : supabase.from('cashiers').select('branch_type, location, name'),
        supabase.from('product_recipes').select('branch_type, trigger_product_id, raw_product_id, qty_per_unit'),
        supabase
          .from('stock_movements')
          .select('id, product_id, product_name, from_location, qty, reason, reference, created_at')
          .like('reason', 'Product recipe sale:%')
          .order('created_at', { ascending: false })
          .limit(100),
      ]);

      if (productError) throw productError;
      if (branchError) throw branchError;
      if (cashierError) throw cashierError;
      if (recipeError) throw recipeError;
      if (usageError) throw usageError;

      const labelMap = { main: 'Main Branch' };
      const branchMap = new Map([['main', 'Main Branch']]);
      (branchRows || []).forEach((branch) => {
        branchMap.set(branch.branch_key, branch.display_name || branch.branch_key);
        labelMap[branch.branch_key] = branch.display_name || branch.branch_key;
      });
      (cashierRows || []).forEach((cashier) => {
        const key = cashier.branch_type || 'main';
        if (key !== 'main' && !branchMap.has(key)) {
          const label = `Franchise · ${cashier.location || cashier.name || key}`;
          branchMap.set(key, label);
          labelMap[key] = label;
        }
      });

      setProducts(productRows || []);
      const branchOptions = Array.from(branchMap.entries()).map(([key, label]) => ({ key, label }));
      setBranches(isFranchiseAdmin
        ? [{
            key: profile.branch,
            label: branchMap.get(profile.branch) || `Your franchise · ${profile.branch}`,
          }]
        : [{ key: '*', label: 'All branches' }, ...branchOptions]);
      if (isFranchiseAdmin) setScope(profile.branch);
      setBranchLabels(labelMap);
      setRecipes(recipeRows || []);
      setUsage(usageRows || []);
      return null;
    } catch (loadError) {
      const message = loadError.message || 'Unable to load product recipes.';
      setError(message);
      return message;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  const recipeForProduct = (id) => {
    const matching = recipes.filter(
      (recipe) => recipe.branch_type === scope && recipe.trigger_product_id === id
    );
    if (matching.length || scope === '*') return matching;
    return recipes.filter(
      (recipe) => recipe.branch_type === '*' && recipe.trigger_product_id === id
    );
  };
  const matchingRecipeForProduct = (id) => recipes.filter(
    (recipe) => recipe.branch_type === scope && recipe.trigger_product_id === id
  );
  const recipeDraftForProduct = (id) => {
    if (Object.prototype.hasOwnProperty.call(drafts, id)) return drafts[id];
    return recipeForProduct(id).map((recipe) => ({
      ingredient_id: recipe.raw_product_id,
      quantity: String(recipe.qty_per_unit),
    }));
  };
  const inheritedRecipeForProduct = (id) => scope === '*'
    ? []
    : recipes.filter((recipe) => recipe.branch_type === '*' && recipe.trigger_product_id === id);

  const updateIngredient = (productKey, index, field, value) => {
    const currentDraft = recipeDraftForProduct(productKey);
    setDrafts((current) => ({
      ...current,
      [productKey]: currentDraft.map((item, itemIndex) =>
        itemIndex === index ? { ...item, [field]: value } : item
      ),
    }));
  };

  const addIngredient = (productKey) => {
    const recipeDraft = recipeDraftForProduct(productKey);
    const available = rawMaterials.find(
      (material) => !recipeDraft.some((item) => item.ingredient_id === material.id)
    );
    setDrafts((current) => ({
      ...current,
      [productKey]: [...recipeDraft, {
        ...EMPTY_INGREDIENT,
        ingredient_id: available?.id || '',
      }],
    }));
  };

  const saveRecipe = async () => {
    setError('');
    setNotice('');
    if (!selectedProducts.length) return setError('Add at least one sellable product to this batch.');
    for (const product of selectedProducts) {
      const recipeDraft = recipeDraftForProduct(product.id);
      if (!recipeDraft.length) return setError(`Add at least one raw material to ${product.name}'s recipe.`);
      if (recipeDraft.some((item) =>
        !item.ingredient_id
        || !Number.isFinite(Number(item.quantity))
        || Number(item.quantity) <= 0
        || Number(item.quantity) !== Math.round(Number(item.quantity) * 1000) / 1000
      )) {
        return setError(`Choose an ingredient and enter a positive quantity with no more than 3 decimals for ${product.name}.`);
      }
      if (new Set(recipeDraft.map((item) => item.ingredient_id)).size !== recipeDraft.length) {
        return setError(`Each raw material can only appear once in ${product.name}'s recipe.`);
      }
    }

    setSaving(true);
    try {
      const batch = selectedProducts.map((product) => ({
        id: product.id,
        name: product.name,
        ingredients: recipeDraftForProduct(product.id),
      }));
      const { savedProducts, failedProduct, error: saveError } = await saveRecipeBatch(supabase, scope, batch);
      const savedNames = savedProducts.map((product) => product.name);
      const refreshError = savedProducts.length ? await loadData() : null;
      if (savedProducts.length && !refreshError) {
        setDrafts((current) => {
          const next = { ...current };
          savedProducts.forEach((product) => { delete next[product.id]; });
          return next;
        });
      }
      if (saveError) {
        const partialMessage = savedNames.length ? `Saved for ${savedNames.join(', ')}. ` : '';
        const refreshMessage = refreshError ? ` Unable to refresh recipes: ${refreshError}` : '';
        setError(`${partialMessage}Unable to save ${failedProduct.name}: ${saveError.message || 'Unknown error.'}${refreshMessage}`);
      } else if (refreshError) {
        setError(`Recipes saved, but unable to refresh them: ${refreshError}`);
      } else {
        setNotice(`Recipes saved for ${savedNames.length} products · ${branches.find((branch) => branch.key === scope)?.label || scope}.`);
      }
      if (savedProducts.length) {
        try {
          await onChange?.();
        } catch (changeError) {
          setNotice('');
          setError((current) => `${current ? `${current} ` : ''}Recipes were saved, but the product list could not be refreshed: ${changeError.message || 'Unknown error.'}`);
        }
      }
    } catch (unexpectedError) {
      setError(`Unable to complete the recipe save. Check the saved recipes before retrying: ${unexpectedError.message || 'Unknown error.'}`);
    } finally {
      setSaving(false);
    }
  };

  const removeRecipe = async (targetProduct) => {
    const matchingRecipe = matchingRecipeForProduct(targetProduct.id);
    if (!matchingRecipe.length) return;
    const confirmation = scope === '*'
      ? `Remove the all-branches recipe for ${targetProduct.name}? Branch-specific recipes will remain unchanged.`
      : `Remove the branch-specific recipe for ${targetProduct.name} and inherit the all-branches recipe instead?`;
    if (!window.confirm(confirmation)) return;
    setError('');
    setNotice('');
    setSaving(true);
    try {
      const { error: removeError } = await supabase.rpc('save_product_recipe', {
        p_branch_type: scope,
        p_product_id: targetProduct.id,
        p_ingredients: [],
      });
      if (removeError) throw removeError;
      setDrafts((current) => {
        const next = { ...current };
        delete next[targetProduct.id];
        return next;
      });
      const refreshError = await loadData();
      if (refreshError) {
        setError(`Recipe removed, but unable to refresh recipes: ${refreshError}`);
      } else {
        setNotice(scope === '*'
          ? `All-branches recipe removed for ${targetProduct.name}.`
          : inheritedRecipeForProduct(targetProduct.id).length
            ? `${targetProduct.name} now inherits the all-branches recipe.`
            : `Branch recipe removed for ${targetProduct.name}.`);
      }
      try {
        await onChange?.();
      } catch (changeError) {
        setNotice('');
        setError((current) => `${current ? `${current} ` : ''}Recipe was removed, but the product list could not be refreshed: ${changeError.message || 'Unknown error.'}`);
      }
    } catch (removeError) {
      setError(removeError.message || 'Unable to remove this recipe.');
    } finally {
      setSaving(false);
    }
  };

  const selectedScopeLabel = branches.find((branch) => branch.key === scope)?.label || scope;
  const visibleUsage = scope === '*'
    ? usage
    : usage.filter((movement) => movement.from_location === scope);

  return (
    <div className={embedded ? 'recipe-embedded' : 'admin-root'}>
      {!embedded && <AdminSidebar />}
      <main className={embedded ? 'recipe-embedded-main' : 'admin-main'}>
        <header className="admin-header recipe-header">
          <div>
            <h2>Product recipes</h2>
            <p>
              {isFranchiseAdmin
                ? `Manage recipes for ${selectedScopeLabel}. Changes apply only to your franchise.`
                : 'Link sellable products to ingredients and automatically deduct stock when sold.'}
            </p>
          </div>
          {!isFranchiseAdmin && (
            <label className="recipe-scope">
              <span>Recipe scope</span>
              <select value={scope} disabled={saving} onChange={(event) => {
                setScope(event.target.value);
                setDrafts({});
                setNotice('');
                setError('');
              }}>
                {branches.map((branch) => (
                  <option key={branch.key} value={branch.key}>{branch.label}</option>
                ))}
              </select>
            </label>
          )}
          {embedded && (
            <button type="button" className="recipe-secondary" onClick={onClose} disabled={saving}>
              Close
            </button>
          )}
        </header>

        <section className="admin-content recipe-content">
          <div className="recipe-tabs" role="tablist" aria-label="Recipe sections">
            <button type="button" className={activeTab === 'recipes' ? 'active' : ''} onClick={() => setActiveTab('recipes')}>
              Recipes
            </button>
            <button type="button" className={activeTab === 'usage' ? 'active' : ''} onClick={() => setActiveTab('usage')}>
              Ingredient usage
            </button>
          </div>

          {error && <div className="recipe-message error">{error}</div>}
          {notice && <div className="recipe-message success">{notice}</div>}
          {loading ? (
            <div className="empty-small">Loading recipes…</div>
          ) : activeTab === 'recipes' ? (
            <div className="recipe-layout">
              <section className="recipe-editor glass-light">
                <div className="recipe-section-heading">
                  <div>
                    <span className="recipe-eyebrow">RECIPE SETUP · {selectedScopeLabel}</span>
                    <h3>Set recipes for multiple products</h3>
                  </div>
                </div>

                {sellableProducts.length === 0 ? (
                  <p className="recipe-empty">Create a sellable product in Products &amp; Stock first.</p>
                ) : rawMaterials.length === 0 ? (
                  <p className="recipe-empty">No raw materials found. Add or receive products in the “Raw Materials” category first.</p>
                ) : (
                  <>
                    <div className="recipe-add-product">
                      <label className="recipe-field" htmlFor="recipe-add-product">
                        <span>Add sellable product</span>
                        <select
                          id="recipe-add-product"
                          value={productIdToAdd}
                          onChange={(event) => setProductToAdd(event.target.value)}
                          disabled={saving || !availableProductsToAdd.length}
                        >
                          {availableProductsToAdd.length === 0 && <option value="">All products added</option>}
                          {availableProductsToAdd.map((product) => (
                            <option key={product.id} value={product.id}>{product.name}</option>
                          ))}
                        </select>
                      </label>
                      <button
                        className="recipe-secondary"
                        type="button"
                        disabled={saving || !productIdToAdd}
                        onClick={() => {
                          setSelectedProductIds((current) => [...current, productIdToAdd]);
                          setProductToAdd('');
                          setNotice('');
                          setError('');
                        }}
                      >
                        + Add product
                      </button>
                    </div>

                    {selectedProducts.length === 0 ? (
                      <p className="recipe-empty">Add products above to configure their ingredient quantities.</p>
                    ) : (
                      <div className="recipe-product-list">
                        {selectedProducts.map((product) => {
                          const recipeDraft = recipeDraftForProduct(product.id);
                          const matchingRecipe = matchingRecipeForProduct(product.id);
                          const inheritedRecipe = inheritedRecipeForProduct(product.id);
                          const availableIngredients = rawMaterials.filter(
                            (material) => !recipeDraft.some((item) => item.ingredient_id === material.id)
                          );
                          return (
                            <section className="recipe-product-card" key={product.id}>
                              <div className="recipe-product-heading">
                                <h4>{product.name}</h4>
                                <button
                                  className="recipe-remove"
                                  type="button"
                                  disabled={saving}
                                  onClick={() => setSelectedProductIds((current) => current.filter((id) => id !== product.id))}
                                >
                                  Remove product
                                </button>
                              </div>
                              <p className="recipe-description">
                                Quantities below are for <strong>one {product.name}</strong>.
                              </p>

                              {!matchingRecipe.length && inheritedRecipe.length > 0 && (
                                <div className="recipe-inherited">
                                  This branch currently uses the all-branches recipe. Saving changes here creates a branch-specific version.
                                </div>
                              )}

                              <div className="recipe-ingredient-list">
                                {recipeDraft.map((item, index) => {
                                  const material = rawMaterials.find((rawProduct) => rawProduct.id === item.ingredient_id);
                                  return (
                                    <div className="recipe-ingredient-row" key={`${product.id}-${index}-${item.ingredient_id}`}>
                                      <label className="recipe-field">
                                        <span>Raw material</span>
                                        <select
                                          value={item.ingredient_id}
                                          disabled={saving}
                                          onChange={(event) => updateIngredient(product.id, index, 'ingredient_id', event.target.value)}
                                        >
                                          <option value="">Choose material</option>
                                          {material && <option value={material.id}>{material.name}</option>}
                                          {availableIngredients.map((rawProduct) => (
                                            <option key={rawProduct.id} value={rawProduct.id}>{rawProduct.name}</option>
                                          ))}
                                        </select>
                                      </label>
                                      <label className="recipe-field">
                                        <span>Quantity per product</span>
                                        <div className="recipe-quantity">
                                          <input
                                            type="number"
                                            min="0.001"
                                            step="0.001"
                                            value={item.quantity}
                                            disabled={saving}
                                            onChange={(event) => updateIngredient(product.id, index, 'quantity', event.target.value)}
                                            placeholder="e.g. 0.1"
                                          />
                                          <span>{material?.unit || 'unit'}</span>
                                        </div>
                                      </label>
                                      <button
                                        className="recipe-remove"
                                        type="button"
                                        disabled={saving}
                                        onClick={() => setDrafts((current) => ({
                                          ...current,
                                          [product.id]: recipeDraft.filter((_, itemIndex) => itemIndex !== index),
                                        }))}
                                        aria-label={`Remove ingredient from ${product.name}`}
                                      >
                                        Remove
                                      </button>
                                    </div>
                                  );
                                })}
                              </div>

                              <div className="recipe-actions">
                                <button
                                  className="recipe-secondary"
                                  type="button"
                                  onClick={() => addIngredient(product.id)}
                                  disabled={saving || !availableIngredients.length}
                                >
                                  + Add material
                                </button>
                                {matchingRecipe.length > 0 && (
                                  <button className="recipe-remove recipe-remove-scope" type="button" onClick={() => removeRecipe(product)} disabled={saving}>
                                    {scope === '*' ? 'Remove recipe' : 'Reset to all-branches'}
                                  </button>
                                )}
                              </div>
                            </section>
                          );
                        })}
                      </div>
                    )}
                    <div className="recipe-batch-actions">
                      <span>{selectedProducts.length} product{selectedProducts.length === 1 ? '' : 's'} in this batch</span>
                      <button className="admin-refresh-btn" type="button" onClick={saveRecipe} disabled={saving || !selectedProducts.length}>
                        {saving ? 'Saving…' : 'Save all recipes'}
                      </button>
                    </div>
                  </>
                )}
              </section>

              <aside className="recipe-summary glass-light">
                <span className="recipe-eyebrow">CURRENT RECIPES</span>
                <h3>{selectedProducts.length ? `${selectedProducts.length} products` : 'No products selected'}</h3>
                <p>{selectedScopeLabel}</p>
                {selectedProducts.map((product) => {
                  const effectiveRecipe = recipeForProduct(product.id);
                  return (
                    <div className="recipe-summary-product" key={product.id}>
                      <h4>{product.name}</h4>
                      {effectiveRecipe.length ? (
                        <ul>
                          {effectiveRecipe.map((item) => {
                            const ingredient = rawMaterials.find((material) => material.id === item.raw_product_id);
                            return (
                              <li key={item.raw_product_id}>
                                <span>{ingredient?.name || 'Unknown ingredient'}</span>
                                <strong>{item.qty_per_unit} {ingredient?.unit || ''}</strong>
                              </li>
                            );
                          })}
                        </ul>
                      ) : (
                        <p className="recipe-empty">No saved recipe yet.</p>
                      )}
                    </div>
                  );
                })}
                <div className="recipe-stock-note">
                  Each sale deducts these quantities from the selling branch’s raw-material stock and records a stock movement.
                </div>
              </aside>
            </div>
          ) : (
            <section className="recipe-usage glass-light">
              <div className="recipe-section-heading">
                <div>
                  <span className="recipe-eyebrow">MOST RECENT 100 MOVEMENTS</span>
                  <h3>Ingredient usage · {selectedScopeLabel}</h3>
                </div>
              </div>
              {visibleUsage.length === 0 ? (
                <p className="recipe-empty">No recipe ingredient usage recorded for this scope yet.</p>
              ) : (
                <div className="recipe-table-wrap">
                  <table>
                    <thead>
                      <tr><th>Date</th><th>Ingredient</th><th>Used by</th><th>Branch</th><th>Quantity</th><th>Order</th></tr>
                    </thead>
                    <tbody>
                      {visibleUsage.map((movement) => (
                        <tr key={movement.id}>
                          <td>{new Date(movement.created_at).toLocaleString()}</td>
                          <td>{movement.product_name}</td>
                          <td>{movement.reason.replace('Product recipe sale: ', '')}</td>
                          <td>{branchLabels[movement.from_location] || movement.from_location}</td>
                          <td>{movement.qty} {rawMaterials.find((material) => material.id === movement.product_id)?.unit || ''}</td>
                          <td>{movement.reference || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </section>
      </main>
    </div>
  );
}
