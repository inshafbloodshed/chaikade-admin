import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { supabase } from '../lib/supabase';
import AdminSidebar from '../components/AdminSidebar';
import { getProfile } from '../lib/auth';
import { recipeAvailability, combinedRecipesForBranch } from '../lib/recipeStock';
import { fetchAllRows } from '../lib/fetchAllRows';
import ProductRecipes from './ProductRecipes';

const UNITS = ['pcs', 'packet', 'box', 'kg', 'g', 'l', 'ml'];

function emptyForm() {
  return { id: null, name: '', category: '', price: '', min_qty: '', image_url: '', unit: 'pcs' };
}

export default function Products() {
  const [products, setProducts] = useState([]);
  const [profile, setProfile] = useState(null);
  const [stockMap, setStockMap] = useState({});         // product_id -> { branch: qty }
  const [warehouseMap, setWarehouseMap] = useState({}); // product_id -> qty
  const [recipeRows, setRecipeRows] = useState([]);
  const [branches, setBranches] = useState([{ key: 'main', label: 'Main Branch' }]);

  // Whole-page branch filter
  const [selectedBranch, setSelectedBranch] = useState('main');

  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState(emptyForm());
  const [newCategory, setNewCategory] = useState(false);
  const [imagePreviewOpen, setImagePreviewOpen] = useState(false);
  const [imagePreviewError, setImagePreviewError] = useState(false);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const fileInputRef = useRef(null);
  const recipeEditorRef = useRef(null);
  const [recipeProductId, setRecipeProductId] = useState(null);

  // Inline quick edit
  const [quickEdit, setQuickEdit] = useState(null); // product_id
  const [quickQty, setQuickQty] = useState('');
  const [quickSaving, setQuickSaving] = useState(false);

  // Distribute modal
  const [distributing, setDistributing] = useState(null);
  const [distBranch, setDistBranch] = useState('main');
  const [distQty, setDistQty] = useState('');
  const [distSaving, setDistSaving] = useState(false);
  const [distError, setDistError] = useState('');

  const categoryOptions = useMemo(
    () => [...new Set(products.map((product) => product.category?.trim()).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b)),
    [products]
  );
  const productNameOptions = useMemo(
    () => products.filter((product) => product.category?.trim() === form.category.trim()),
    [products, form.category]
  );

  const loadAll = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    const currentProfile = await getProfile(true);
    const isFranchiseAdmin = currentProfile?.role === 'franchise_admin';
    setProfile(currentProfile);
    const [{ data: prods, error: productsError }, { data: allStock, error: stockError }, { data: wh, error: warehouseError }, { data: cashiers, error: cashiersError }, { data: recipes, error: recipeError }, { data: adminRecipes, error: adminRecipeError }] =
      await Promise.all([
        supabase.from('products').select('*').order('name', { ascending: true }),
        isFranchiseAdmin
          ? supabase
              .from('branch_stock')
              .select('*')
              .eq('branch_type', currentProfile.branch)
          : supabase.from('branch_stock').select('*'),
        isFranchiseAdmin
          ? Promise.resolve({ data: [] })
          : supabase.from('warehouse_stock').select('*'),
        isFranchiseAdmin
          ? Promise.resolve({ data: [] })
          : supabase.from('cashiers').select('branch_type, location, name'),
        fetchAllRows(() => supabase.from('product_recipes').select('*').order('id'))
          .then((data) => ({ data, error: null }), (error) => ({ data: null, error })),
        fetchAllRows(() => supabase.from('admin_product_recipes').select('*').order('id'))
          .then((data) => ({ data, error: null }), (error) => ({ data: null, error })),
      ]);

    const loadFailure = productsError || stockError || warehouseError || cashiersError || recipeError || adminRecipeError;
    if (loadFailure) {
      setLoadError(`Unable to load products: ${loadFailure.message}`);
      setLoading(false);
      return;
    }
    setProducts(prods || []);
    setRecipeRows([
      ...(recipes || []).map((row) => ({ ...row, source: 'cashier' })),
      ...(adminRecipes || []).map((row) => ({ ...row, source: 'admin' })),
    ]);

    // branches
    const map = isFranchiseAdmin
      ? new Map([[currentProfile.branch, currentProfile.location || currentProfile.branch]])
      : new Map([['main', 'Main Branch']]);
    (cashiers || []).forEach((c) => {
      const k = c.branch_type || 'main';
      if (k === 'main') return;
      if (!map.has(k)) map.set(k, `Franchise · ${c.location || c.name || k}`);
    });
    (allStock || []).forEach((s) => {
      if (s.branch_type && !map.has(s.branch_type)) {
        map.set(
          s.branch_type,
          s.branch_type === 'main' ? 'Main Branch' : `Franchise · ${s.branch_type}`
        );
      }
    });
    const branchList = Array.from(map.entries()).map(([key, label]) => ({ key, label }));
    setBranches(branchList);

    // Keep selectedBranch valid
    setSelectedBranch((prev) => {
      if (isFranchiseAdmin) return currentProfile.branch;
      if (branchList.find((b) => b.key === prev)) return prev;
      return branchList[0]?.key || 'main';
    });

    const smap = {};
    (allStock || []).forEach((s) => {
      if (!smap[s.product_id]) smap[s.product_id] = {};
      smap[s.product_id][s.branch_type] = s.qty;
    });
    setStockMap(smap);

    const wmap = {};
    (wh || []).forEach((w) => { wmap[w.product_id] = w.qty; });
    setWarehouseMap(wmap);

    setLoading(false);
  }, []);

  useEffect(() => { loadAll(); }, [loadAll]);
  useEffect(() => {
    if (recipeProductId) recipeEditorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [recipeProductId]);

  // -------- Form --------
  const openAdd = () => {
    setForm(emptyForm());
    setNewCategory(false);
    setError('');
    setImagePreviewOpen(false);
    setImagePreviewError(false);
    setShowForm(true);
  };

  const openEdit = (p) => {
    setForm({
      id: p.id,
      name: p.name,
      category: p.category?.trim() || '',
      price: String(p.price),
      min_qty: String(p.min_qty),
      image_url: p.image_url || '',
      unit: p.unit || 'pcs',
    });
    setNewCategory(false);
    setError('');
    setImagePreviewOpen(false);
    setImagePreviewError(false);
    setShowForm(true);
  };

  const handleImageUpload = async (file) => {
    if (!file) return;
    setUploading(true);
    setError('');
    const ext = file.name.split('.').pop();
    const fileName = `${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
    const { error: upErr } = await supabase.storage
      .from('product-images')
      .upload(fileName, file, { upsert: false });
    if (upErr) {
      setError('Image upload failed: ' + upErr.message);
      setUploading(false);
      return;
    }
    const { data: urlData } = supabase.storage.from('product-images').getPublicUrl(fileName);
    setForm((prev) => ({ ...prev, image_url: urlData.publicUrl }));
    setImagePreviewError(false);
    setImagePreviewOpen(false);
    setUploading(false);
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setError('');
    if (!form.name.trim()) return setError('Name is required');
    const enteredCategory = form.category.trim();
    const category = categoryOptions.find((option) => option.toLowerCase() === enteredCategory.toLowerCase())
      || enteredCategory;
    if (!category) return setError('Category is required');
    if (products.some((product) => (
      product.id !== form.id
      && product.name?.trim().toLowerCase() === form.name.trim().toLowerCase()
      && product.category?.trim().toLowerCase() === category.toLowerCase()
    ))) return setError('This product already exists in the selected category. Select it to edit its details.');
    const price = Number(form.price);
    const minQty = Number(form.min_qty);
    if (isNaN(price) || price < 0) return setError('Enter a valid price');
    if (isNaN(minQty) || minQty < 0) return setError('Enter a valid min qty');

    setSaving(true);
    try {
      if (form.id) {
        const { error: updErr } = await supabase
          .from('products')
          .update({
            name: form.name.trim(),
            category,
            price,
            min_qty: minQty,
            image_url: form.image_url || null,
            is_raw: category === 'Raw Materials',
            unit: form.unit,
            updated_at: new Date().toISOString(),
          })
          .eq('id', form.id);
        if (updErr) throw updErr;
      } else {
        const { data: prod, error: insErr } = await supabase
          .from('products')
          .insert({
            branch_type: 'main',
            name: form.name.trim(),
            category,
            price,
            qty: 0,
            min_qty: minQty,
            image_url: form.image_url || null,
            is_raw: category === 'Raw Materials',
            unit: form.unit,
          })
          .select()
          .single();
        if (insErr) throw insErr;
        await supabase.from('warehouse_stock').insert({ product_id: prod.id, qty: 0 });
      }
      setShowForm(false);
      await loadAll();
    } catch (err) {
      setError('Failed to save: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (p) => {
    if (!confirm(`Delete "${p.name}"? Stock rows will also be removed. Existing bills will keep their saved item details.`)) return;
    const { error: err } = await supabase.from('products').delete().eq('id', p.id);
    if (err) return alert('Delete failed: ' + err.message);
    await loadAll();
  };

  // -------- Quick stock edit (uses selectedBranch) --------
  const startQuickEdit = (p) => {
    setQuickEdit(p.id);
    setQuickQty(String(stockMap[p.id]?.[selectedBranch] ?? 0));
  };
  const cancelQuickEdit = () => { setQuickEdit(null); setQuickQty(''); };

  const saveQuickEdit = async (productId) => {
    const qty = Number(quickQty);
    if (isNaN(qty) || qty < 0) return alert('Enter a valid quantity');
    setQuickSaving(true);
    try {
      const existing = stockMap[productId]?.[selectedBranch];
      if (existing === undefined) {
        await supabase.from('branch_stock').insert({
          branch_type: selectedBranch,
          product_id: productId,
          qty,
        });
      } else {
        await supabase
          .from('branch_stock')
          .update({ qty, updated_at: new Date().toISOString() })
          .eq('branch_type', selectedBranch)
          .eq('product_id', productId);
      }
      const prod = products.find((p) => p.id === productId);
      await supabase.from('stock_updates').insert({
        branch_type: selectedBranch,
        product_id: productId,
        product_name: prod?.name || '',
        prev_qty: existing ?? 0,
        new_qty: qty,
        delta: qty - (existing ?? 0),
        reason: 'Admin quick stock edit',
      });
      setQuickEdit(null);
      setQuickQty('');
      await loadAll();
    } catch (err) {
      alert('Failed to save: ' + err.message);
    } finally {
      setQuickSaving(false);
    }
  };

  // -------- Distribute (warehouse → branch, uses selectedBranch default) --------
  const openDistribute = (p) => {
    setDistributing(p);
    setDistBranch(selectedBranch);
    setDistQty('');
    setDistError('');
  };

  const handleDistribute = async (e) => {
    e.preventDefault();
    setDistError('');
    const qty = Number(distQty);
    if (!qty || qty <= 0) return setDistError('Enter a valid quantity');

    const available = warehouseMap[distributing.id] ?? 0;
    if (qty > available)
      return setDistError(`Only ${available} available in warehouse`);

    setDistSaving(true);
    try {
      const { data: whRow } = await supabase
        .from('warehouse_stock')
        .select('id, qty')
        .eq('product_id', distributing.id)
        .maybeSingle();

      const newWh = (whRow?.qty ?? 0) - qty;
      if (newWh < 0) throw new Error('Insufficient warehouse stock');

      if (whRow) {
        await supabase
          .from('warehouse_stock')
          .update({ qty: newWh, updated_at: new Date().toISOString() })
          .eq('id', whRow.id);
      } else {
        await supabase.from('warehouse_stock').insert({ product_id: distributing.id, qty: newWh });
      }

      const existing = stockMap[distributing.id]?.[distBranch];
      if (existing === undefined) {
        await supabase.from('branch_stock').insert({
          branch_type: distBranch,
          product_id: distributing.id,
          qty,
        });
      } else {
        await supabase
          .from('branch_stock')
          .update({ qty: existing + qty, updated_at: new Date().toISOString() })
          .eq('branch_type', distBranch)
          .eq('product_id', distributing.id);
      }

      await supabase.from('stock_movements').insert({
        product_id: distributing.id,
        product_name: distributing.name,
        from_location: 'warehouse',
        to_location: distBranch,
        qty,
        reason: 'Distribution',
      });

      setDistributing(null);
      await loadAll();
    } catch (err) {
      setDistError(err.message);
    } finally {
      setDistSaving(false);
    }
  };

  // Total = warehouse + all branches
  const totalStock = (pid) => {
    const w = warehouseMap[pid] ?? 0;
    const bs = stockMap[pid] || {};
    const sumBranches = Object.values(bs).reduce((s, q) => s + Number(q || 0), 0);
    return w + sumBranches;
  };

  const recipeMaps = useMemo(() => Object.fromEntries(
    branches.map((branch) => [branch.key, combinedRecipesForBranch(recipeRows, branch.key)])
  ), [branches, recipeRows]);
  const branchQty = (product, branch) => {
    const rules = recipeMaps[branch]?.[String(product.id)];
    const ingredientStock = Object.fromEntries(products.filter((p) => p.is_raw).map((p) => [
      String(p.id), Number(stockMap[p.id]?.[branch] ?? 0),
    ]));
    return (product.is_raw ? null : recipeAvailability(rules, ingredientStock))
      ?? Number(stockMap[product.id]?.[branch] ?? (!product.is_raw && branch === 'main' ? product.qty : 0) ?? 0);
  };

  // Selected branch label
  const selectedBranchLabel =
    branches.find((b) => b.key === selectedBranch)?.label || selectedBranch;
  const isFranchiseAdmin = profile?.role === 'franchise_admin';

  return (
    <div className="admin-root">
      <AdminSidebar />

      <main className="admin-main">
        <header className="admin-header">
          <div>
            <h2>Products &amp; Stock</h2>
            <p>
              {isFranchiseAdmin
                ? `Product stock for ${selectedBranchLabel}`
                : 'Stock overview — distribution to branches'}
            </p>
          </div>
          <div className="products-header-actions">
            {!isFranchiseAdmin && <div className="filter-group">
              <label>Selected Branch</label>
              <select
                value={selectedBranch}
                onChange={(e) => setSelectedBranch(e.target.value)}
              >
                {branches.map((b) => (
                  <option key={b.key} value={b.key}>{b.label}</option>
                ))}
              </select>
            </div>}
            {!isFranchiseAdmin && <button className="admin-refresh-btn" onClick={showForm ? () => setShowForm(false) : openAdd} disabled={loading || Boolean(loadError)}>
              {showForm ? '✕ Close' : '➕ Add Product'}
            </button>}
          </div>
        </header>

        <section className="admin-content">
          {loadError && <p className="error" role="alert">{loadError}</p>}
          {recipeProductId && (
            <section ref={recipeEditorRef} aria-label="Manage admin recipe">
              <ProductRecipes
                key={recipeProductId}
                initialProductId={recipeProductId}
                embedded
                onClose={() => { setRecipeProductId(null); loadAll(); }}
                onChange={loadAll}
              />
            </section>
          )}
          {showForm && !isFranchiseAdmin && (
            <div className="prod-form-card glass-light">
              <div className="prod-form-heading">
                <div className="prod-form-heading-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m12 3 9 5-9 5-9-5 9-5Z" />
                    <path d="M3 8v9l9 5 9-5V8M12 13v9" />
                  </svg>
                </div>
                <div className="prod-form-heading-copy">
                  <span className="prod-form-eyebrow">{form.id ? 'PRODUCT DETAILS' : 'PRODUCT CATALOG'}</span>
                  <h3>{form.id ? 'Edit product' : 'Add a product'}</h3>
                  <p>{form.id ? 'Update its details and reorder level.' : 'Add a new item to your catalog and set its pricing.'}</p>
                </div>
                <button
                  type="button"
                  className="prod-form-close"
                  onClick={() => setShowForm(false)}
                  disabled={saving}
                  aria-label="Close product form"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                    <path d="m18 6-12 12M6 6l12 12" />
                  </svg>
                </button>
              </div>
              <form onSubmit={handleSave} className="prod-form">
                <div className="prod-form-grid">
                  <div className="grn-field prod-form-field">
                    <label htmlFor="product-category">Category</label>
                    <select
                      id="product-category"
                      value={newCategory ? '__new_category__' : form.category}
                      onChange={(e) => {
                        const addingCategory = e.target.value === '__new_category__';
                        setNewCategory(addingCategory);
                        setForm((previous) => ({
                          ...previous,
                          category: addingCategory ? '' : e.target.value,
                          name: previous.id ? previous.name : '',
                        }));
                      }}
                      required
                    >
                      <option value="">Select a category</option>
                      {categoryOptions.map((category) => <option key={category} value={category}>{category}</option>)}
                      <option value="__new_category__">+ Add a new category</option>
                    </select>
                    {newCategory && (
                      <input
                        aria-label="New category name"
                        value={form.category}
                        onChange={(e) => setForm({ ...form, category: e.target.value })}
                        placeholder="Type a new category"
                        required
                      />
                    )}
                  </div>
                  {!form.id && form.category.trim() && productNameOptions.length > 0 && (
                    <div className="grn-field prod-form-field">
                      <label htmlFor="existing-product">Existing product in this category</label>
                      <select id="existing-product" value="" onChange={(e) => {
                        const product = productNameOptions.find((item) => String(item.id) === e.target.value);
                        if (product) openEdit(product);
                      }}>
                        <option value="">Add a new product or select one to edit</option>
                        {productNameOptions.map((product) => (
                          <option key={product.id} value={product.id}>{product.name}</option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div className="grn-field prod-form-field">
                    <label htmlFor="product-name">Product name <span>Required</span></label>
                    <input
                      id="product-name"
                      value={form.name}
                      onChange={(e) => setForm({ ...form, name: e.target.value })}
                      placeholder="Type a product name"
                      required
                    />
                  </div>
                  <div className="grn-field prod-form-field">
                    <label htmlFor="product-price">Selling price <span>Rs.</span></label>
                    <input id="product-price" type="number" min="0" step="0.01" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} placeholder="0.00" required />
                  </div>
                  <div className="grn-field prod-form-field">
                    <label htmlFor="product-min-qty">Minimum stock level</label>
                    <input id="product-min-qty" type="number" min="0" value={form.min_qty} onChange={(e) => setForm({ ...form, min_qty: e.target.value })} placeholder="0" />
                    <small>Get a low-stock alert at this quantity.</small>
                  </div>
                  {form.category === 'Raw Materials' && (
                    <div className="grn-field prod-form-field">
                      <label htmlFor="product-unit">Stock unit</label>
                      <select id="product-unit" value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })}>
                        {UNITS.map((unit) => <option key={unit} value={unit}>{unit}</option>)}
                      </select>
                      <small>Recipes deduct ingredients using this unit.</small>
                    </div>
                  )}
                </div>

                <div className="grn-field prod-image-field">
                  <div className="prod-image-label-row">
                    <label>Product image <span>Optional</span></label>
                    <button type="button" className="prod-image-button" onClick={() => fileInputRef.current?.click()} disabled={uploading}>
                      {uploading ? 'Uploading…' : form.image_url ? 'Change image' : 'Choose image'}
                    </button>
                  </div>
                  <input ref={fileInputRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => handleImageUpload(e.target.files[0])} />
                  <div className={`prod-image-dropzone ${form.image_url ? 'has-image' : ''}`}>
                    {form.image_url && !imagePreviewError ? (
                      <button
                        type="button"
                        className="prod-image-preview-trigger"
                        onClick={() => setImagePreviewOpen((expanded) => !expanded)}
                        aria-expanded={imagePreviewOpen}
                      >
                        <img
                          src={form.image_url}
                          alt="Product preview"
                          className="prod-image-preview"
                          onError={() => setImagePreviewError(true)}
                        />
                        <span>{imagePreviewOpen ? 'Collapse' : 'Expand'}</span>
                      </button>
                    ) : (
                      <span className="prod-image-upload-icon" aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M12 16V4m0 0L8 8m4-4 4 4" />
                          <path d="M20 16.5v2A1.5 1.5 0 0 1 18.5 20h-13A1.5 1.5 0 0 1 4 18.5v-2" />
                        </svg>
                      </span>
                    )}
                    <div className="prod-image-copy">
                      <strong>{imagePreviewError ? 'Preview unavailable' : form.image_url ? 'Image ready' : 'Add a product photo'}</strong>
                      <span>{imagePreviewError ? 'The uploaded image could not be loaded. Choose it again to retry.' : form.image_url ? 'Select the thumbnail to expand the preview.' : 'Choose an image to add it to this product.'}</span>
                    </div>
                  </div>
                  {form.image_url && !imagePreviewError && imagePreviewOpen && (
                    <div className="prod-image-expanded">
                      <img
                        src={form.image_url}
                        alt={`${form.name || 'Product'} expanded preview`}
                        onError={() => setImagePreviewError(true)}
                      />
                    </div>
                  )}
                </div>

                {error && <p className="error prod-form-error">{error}</p>}

                <div className="prod-form-actions">
                  <button type="button" className="prod-form-cancel" onClick={() => setShowForm(false)} disabled={saving}>Cancel</button>
                  <button type="submit" className="prod-form-submit" disabled={saving || uploading}>
                    {saving ? 'Saving…' : form.id ? 'Update product' : 'Save product'}
                    {!saving && <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>}
                  </button>
                </div>
              </form>
            </div>
          )}

          {loading ? (
            <div className="empty-small">Loading…</div>
          ) : loadError ? null : products.length === 0 ? (
            <div className="empty-small">No products yet — click ➕ Add Product</div>
          ) : (
            <div className="prod-grid">
              {products.map((p) => {
                const wh = warehouseMap[p.id] ?? 0;
                const selectedRules = !p.is_raw && recipeMaps[selectedBranch]?.[String(p.id)]?.length;
                const hasConflict = (branch) => recipeMaps[branch]?.[String(p.id)]?.some((rule) => rule.conflict);
                const selectedConflict = !p.is_raw && hasConflict(selectedBranch);
                const anyConflict = !p.is_raw && branches.some((b) => hasConflict(b.key));
                const hasRecipe = !p.is_raw && branches.some((b) => recipeMaps[b.key]?.[String(p.id)]?.length);
                const selectedQty = branchQty(p, selectedBranch);
                const total = isFranchiseAdmin
                  ? selectedQty
                  : hasRecipe ? branches.reduce((sum, b) => sum + branchQty(p, b.key), 0) : totalStock(p.id);
                const isLow = total <= p.min_qty;
                const isSelectedLow = selectedQty <= p.min_qty;
                const editingThis = quickEdit === p.id;

                return (
                  <div key={p.id} className={`prod-card glass-light ${isLow ? 'prod-low' : ''}`}>
                    <div className="prod-card-img">
                      {p.image_url ? <img src={p.image_url} alt={p.name} /> : <span className="prod-img-fallback">🍽️</span>}
                    </div>
                    <div className="prod-card-info">
                      <div className="prod-card-name">{p.name}</div>
                      <div className="prod-card-cat">{p.category}</div>
                      <div className="prod-card-price">Rs. {p.price}</div>

                      <div className="prod-stock-summary">
                        <div className="stock-sum-row">
                          <span>{hasRecipe && !isFranchiseAdmin ? 'Branch availability' : 'Total Stock'}</span>
                          <strong className={isLow ? 'low-qty' : ''}>{anyConflict ? 'Recipe conflict' : total}</strong>
                        </div>
                        {!isFranchiseAdmin && <div className="stock-sum-row">
                          <span>{hasRecipe ? 'Warehouse (stored)' : 'Warehouse'}</span>
                          <strong>{wh}</strong>
                        </div>}

                        <div className="stock-sum-row branch-selected-row">
                          <span>{selectedBranchLabel}</span>
                          {editingThis ? (
                            <div className="quick-stock-edit">
                              <input
                                type="number"
                                min="0"
                                value={quickQty}
                                onChange={(e) => setQuickQty(e.target.value)}
                                autoFocus
                              />
                              <button className="quick-save" onClick={() => saveQuickEdit(p.id)} disabled={quickSaving}>
                                {quickSaving ? '…' : '💾'}
                              </button>
                              <button className="quick-cancel" onClick={cancelQuickEdit} disabled={quickSaving}>✕</button>
                            </div>
                          ) : (
                            <div className="prod-stock-value-group">
                              <strong className={isSelectedLow ? 'low-qty' : ''}>{selectedConflict ? 'Recipe conflict' : selectedQty}</strong>
                              {!isFranchiseAdmin && !selectedRules && <button className="quick-edit-btn" onClick={() => startQuickEdit(p)} title="Quick edit stock">✏️</button>}
                            </div>
                          )}
                        </div>

                        {/* Other branches */}
                        {!isFranchiseAdmin && branches.filter((b) => b.key !== selectedBranch).map((b) => (
                          <div key={b.key} className="stock-sum-row branch-other-row">
                            <span>{b.label}</span>
                            <strong>{hasConflict(b.key) ? 'Recipe conflict' : branchQty(p, b.key)}</strong>
                          </div>
                        ))}

                        <div className="prod-min">Min level: {p.min_qty}</div>
                      </div>
                    </div>

                    {isLow && <div className="prod-low-badge">{anyConflict ? 'RECIPE CONFLICT' : 'LOW'}</div>}

                    {(!isFranchiseAdmin || (!p.is_raw && ['main', profile.branch].includes(p.branch_type || 'main'))) && (
                      <div className="prod-card-actions">
                        {!p.is_raw && (
                          <button className="prod-edit-btn" onClick={() => setRecipeProductId(p.id)} aria-label={`Manage admin recipe for ${p.name}`}>
                            Manage admin recipe
                          </button>
                        )}
                        {!isFranchiseAdmin && (
                          <>
                            {!hasRecipe && <button className="prod-edit-btn" onClick={() => openDistribute(p)}>📤 Distribute</button>}
                            <button className="prod-edit-btn" onClick={() => openEdit(p)}>✏️ Edit</button>
                            <button className="prod-delete-btn" onClick={() => handleDelete(p)}>🗑</button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </main>

      {/* Distribute modal */}
      {distributing && !isFranchiseAdmin && (
        <div className="modal-backdrop" onClick={() => setDistributing(null)}>
          <div className="modal-card glass" onClick={(e) => e.stopPropagation()}>
            <h3>Distribute — {distributing.name}</h3>
            <p className="modal-sub">
              Warehouse available: <strong>{warehouseMap[distributing.id] ?? 0}</strong>
            </p>
            <form onSubmit={handleDistribute} className="modal-form">
              <div className="grn-field">
                <label>Branch</label>
                <select value={distBranch} onChange={(e) => setDistBranch(e.target.value)}>
                  {branches.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}
                </select>
              </div>
              <div className="grn-field">
                <label>Quantity</label>
                <input type="number" min="1" value={distQty} onChange={(e) => setDistQty(e.target.value)} autoFocus />
              </div>
              {distError && <p className="error">{distError}</p>}
              <div className="grn-form-actions">
                <button type="button" className="filter-reset" onClick={() => setDistributing(null)} disabled={distSaving}>Cancel</button>
                <button type="submit" className="admin-refresh-btn" disabled={distSaving}>
                  {distSaving ? 'Distributing…' : '📤 Distribute'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}