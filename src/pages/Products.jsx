import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { supabase } from '../lib/supabase';
import AdminSidebar from '../components/AdminSidebar';

const CATEGORIES = ['Snacks', 'Shorteats', 'Beverages', 'Serving Items', 'Packaging', 'Cleaning', 'Other'];

function emptyForm() {
  return { id: null, name: '', category: 'Snacks', price: '', min_qty: '', image_url: '' };
}

export default function Products() {
  const [products, setProducts] = useState([]);
  const [stockMap, setStockMap] = useState({});         // product_id -> { branch: qty }
  const [warehouseMap, setWarehouseMap] = useState({}); // product_id -> qty
  const [branches, setBranches] = useState([{ key: 'main', label: 'Main Branch' }]);

  // Whole-page branch filter
  const [selectedBranch, setSelectedBranch] = useState('main');

  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState(emptyForm());

  const [loading, setLoading] = useState(true);
  const fileInputRef = useRef(null);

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

  const loadAll = useCallback(async () => {
    setLoading(true);
    const [{ data: prods }, { data: allStock }, { data: wh }, { data: cashiers }] =
      await Promise.all([
        supabase.from('products').select('*').order('name', { ascending: true }),
        supabase.from('branch_stock').select('*'),
        supabase.from('warehouse_stock').select('*'),
        supabase.from('cashiers').select('branch_type, location, name'),
      ]);

    setProducts(prods || []);

    // branches
    const map = new Map([['main', 'Main Branch']]);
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

  // -------- Form --------
  const openAdd = () => {
    setForm(emptyForm());
    setError('');
    setShowForm(true);
  };

  const openEdit = (p) => {
    setForm({
      id: p.id,
      name: p.name,
      category: p.category,
      price: String(p.price),
      min_qty: String(p.min_qty),
      image_url: p.image_url || '',
    });
    setError('');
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
    setUploading(false);
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setError('');
    if (!form.name.trim()) return setError('Name is required');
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
            category: form.category,
            price,
            min_qty: minQty,
            image_url: form.image_url || null,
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
            category: form.category,
            price,
            qty: 0,
            min_qty: minQty,
            image_url: form.image_url || null,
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
    if (!confirm(`Delete "${p.name}"? Stock rows will also be removed.`)) return;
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

  // Selected branch label
  const selectedBranchLabel =
    branches.find((b) => b.key === selectedBranch)?.label || selectedBranch;

  return (
    <div className="admin-root">
      <AdminSidebar />

      <main className="admin-main">
        <header className="admin-header">
          <div>
            <h2>Products & Stock</h2>
            <p>Stock overview — distribution to branches</p>
          </div>
          <div className="products-header-actions">
            <div className="filter-group">
              <label>Selected Branch</label>
              <select
                value={selectedBranch}
                onChange={(e) => setSelectedBranch(e.target.value)}
              >
                {branches.map((b) => (
                  <option key={b.key} value={b.key}>{b.label}</option>
                ))}
              </select>
            </div>
            <button className="admin-refresh-btn" onClick={showForm ? () => setShowForm(false) : openAdd}>
              {showForm ? '✕ Close' : '➕ Add Product'}
            </button>
          </div>
        </header>

        <section className="admin-content">
          {showForm && (
            <div className="prod-form-card glass-light">
              <h3>{form.id ? 'Edit Product' : 'New Product'}</h3>
              <form onSubmit={handleSave} className="prod-form">
                <div className="prod-form-grid">
                  <div className="grn-field"><label>Name</label><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></div>
                  <div className="grn-field"><label>Category</label>
                    <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                      {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </div>
                  <div className="grn-field"><label>Price (Rs.)</label><input type="number" min="0" step="0.01" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} required /></div>
                  <div className="grn-field"><label>Min Reorder Qty</label><input type="number" min="0" value={form.min_qty} onChange={(e) => setForm({ ...form, min_qty: e.target.value })} /></div>
                </div>

                <div className="grn-field">
                  <label>Product Image</label>
                  <input ref={fileInputRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => handleImageUpload(e.target.files[0])} />
                  <div className="prod-image-row">
                    <button type="button" className="filter-reset" onClick={() => fileInputRef.current?.click()} disabled={uploading}>
                      {uploading ? 'Uploading…' : form.image_url ? '🔄 Change Image' : '📷 Upload Image'}
                    </button>
                    {form.image_url && <img src={form.image_url} alt="preview" className="prod-image-preview" />}
                  </div>
                </div>

                {error && <p className="error">{error}</p>}

                <div className="grn-form-actions">
                  <button type="button" className="filter-reset" onClick={() => setShowForm(false)} disabled={saving}>Cancel</button>
                  <button type="submit" className="admin-refresh-btn" disabled={saving || uploading}>
                    {saving ? 'Saving…' : form.id ? '💾 Update Product' : '💾 Save Product'}
                  </button>
                </div>
              </form>
            </div>
          )}

          {loading ? (
            <div className="empty-small">Loading…</div>
          ) : products.length === 0 ? (
            <div className="empty-small">No products yet — click ➕ Add Product</div>
          ) : (
            <div className="prod-grid">
              {products.map((p) => {
                const wh = warehouseMap[p.id] ?? 0;
                const branchStocks = stockMap[p.id] || {};
                const selectedQty = branchStocks[selectedBranch] ?? 0;
                const total = totalStock(p.id);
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
                          <span>Total Stock</span>
                          <strong className={isLow ? 'low-qty' : ''}>{total}</strong>
                        </div>
                        <div className="stock-sum-row">
                          <span>Warehouse</span>
                          <strong>{wh}</strong>
                        </div>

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
                              <strong className={isSelectedLow ? 'low-qty' : ''}>{selectedQty}</strong>
                              <button className="quick-edit-btn" onClick={() => startQuickEdit(p)} title="Quick edit stock">✏️</button>
                            </div>
                          )}
                        </div>

                        {/* Other branches */}
                        {branches.filter((b) => b.key !== selectedBranch).map((b) => (
                          <div key={b.key} className="stock-sum-row branch-other-row">
                            <span>{b.label}</span>
                            <strong>{branchStocks[b.key] ?? 0}</strong>
                          </div>
                        ))}

                        <div className="prod-min">Min level: {p.min_qty}</div>
                      </div>
                    </div>

                    {isLow && <div className="prod-low-badge">LOW</div>}

                    <div className="prod-card-actions">
                      <button className="prod-edit-btn" onClick={() => openDistribute(p)}>📤 Distribute</button>
                      <button className="prod-edit-btn" onClick={() => openEdit(p)}>✏️ Edit</button>
                      <button className="prod-delete-btn" onClick={() => handleDelete(p)}>🗑</button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </main>

      {/* Distribute modal */}
      {distributing && (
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