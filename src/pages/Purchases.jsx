import { useState, useEffect, useCallback, useMemo } from 'react';
import { supabase } from '../lib/supabase';
import AdminSidebar from '../components/AdminSidebar';

const UNITS = ['pcs', 'packet', 'box', 'kg', 'g', 'l', 'ml'];

function newItem() {
  return {
    key: Date.now() + Math.random(),
    product_id: '',
    category: '',
    item_name: '',
    unit: 'pcs',
    qty: '',
    unit_price: '',
  };
}

export default function Purchases() {
  const [products, setProducts] = useState([]);
  const [purchases, setPurchases] = useState([]);
  const [purchaseItems, setPurchaseItems] = useState({});
  const [catalog, setCatalog] = useState({ categories: [], products: [] });

  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [expandedId, setExpandedId] = useState(null);

  const [form, setForm] = useState({
    supplier_name: '',
    supplier_phone: '',
    invoice_no: '',
    purchase_date: new Date().toISOString().slice(0, 10),
    notes: '',
    items: [],
  });

  // -------- Load --------
  const loadData = useCallback(async () => {
    const [{ data: prods }, { data: purs }, { data: items }, { data: catData }] =
      await Promise.all([
        supabase.from('products').select('*').order('name'),
        supabase.from('purchases').select('*').order('created_at', { ascending: false }),
        supabase.from('purchase_items').select('*'),
        supabase.from('grn_catalog').select('*'),
      ]);
    setProducts(prods || []);
    setPurchases(purs || []);

    const grouped = {};
    (items || []).forEach((it) => {
      if (!grouped[it.purchase_id]) grouped[it.purchase_id] = [];
      grouped[it.purchase_id].push(it);
    });
    setPurchaseItems(grouped);

    const categories = (catData || []).filter((c) => c.kind === 'category').map((c) => c.name);
    const catProducts = (catData || [])
      .filter((c) => c.kind === 'product')
      .map((c) => ({ name: c.name, category_name: c.category_name || '' }));
    setCatalog({ categories: [...new Set(categories)], products: catProducts });
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  const resetForm = () => {
    setForm({
      supplier_name: '',
      supplier_phone: '',
      invoice_no: '',
      purchase_date: new Date().toISOString().slice(0, 10),
      notes: '',
      items: [newItem()],
    });
    setError('');
  };

  // -------- Item handlers --------
  const addItem = () =>
    setForm((prev) => ({ ...prev, items: [...prev.items, newItem()] }));
  const removeItem = (key) =>
    setForm((prev) => ({ ...prev, items: prev.items.filter((it) => it.key !== key) }));
  const updateItem = (key, field, value) =>
    setForm((prev) => ({
      ...prev,
      items: prev.items.map((it) => (it.key === key ? { ...it, [field]: value } : it)),
    }));

  const updateCategory = (itemKey, value) => {
    setForm((prev) => ({
      ...prev,
      items: prev.items.map((it) => {
        if (it.key !== itemKey) return it;
        let product_id = it.product_id;
        if (product_id) {
          const prod = products.find((p) => p.id === product_id);
          if (prod && prod.category !== value) product_id = '';
        }
        return { ...it, category: value, product_id };
      }),
    }));
  };

  const pickProduct = (key, productId) => {
    const prod = products.find((p) => p.id === productId);
    setForm((prev) => ({
      ...prev,
      items: prev.items.map((it) =>
        it.key === key
          ? {
              ...it,
              product_id: productId,
              item_name: prod?.name || it.item_name,
              category: prod?.category || it.category,
            }
          : it
      ),
    }));
  };

  const lineTotal = (it) => Number(it.qty || 0) * Number(it.unit_price || 0);
  const grandTotal = useMemo(
    () => form.items.reduce((s, it) => s + lineTotal(it), 0),
    [form.items]
  );

  // -------- Save GRN (goes to warehouse) --------
  const handleSave = async (e) => {
    e.preventDefault();
    setError('');

    if (form.items.length === 0) return setError('Add at least one item');

    for (const it of form.items) {
      if (!it.category.trim()) return setError('Each item needs a category');
      if (!it.item_name.trim()) return setError('Each item needs a product name');
      if (!Number(it.qty) || Number(it.qty) <= 0)
        return setError(`Invalid quantity for ${it.item_name}`);
      if (Number(it.unit_price) < 0)
        return setError(`Invalid price for ${it.item_name}`);
    }

    setSaving(true);
    try {
      const { data: grnData, error: grnErr } = await supabase.rpc('generate_grn_number');
      if (grnErr) throw grnErr;
      const grnNumber = grnData || `GRN-${Date.now()}`;

      const { data: purchase, error: pErr } = await supabase
        .from('purchases')
        .insert({
          grn_number: grnNumber,
          branch_type: 'main',
          supplier_name: form.supplier_name.trim(),
          supplier_phone: form.supplier_phone.trim(),
          invoice_no: form.invoice_no.trim(),
          purchase_date: form.purchase_date,
          total_amount: grandTotal,
          notes: form.notes.trim(),
          status: 'received',
        })
        .select()
        .single();
      if (pErr) throw pErr;

      const itemRows = form.items.map((it) => ({
        purchase_id: purchase.id,
        product_id: it.product_id || null,
        item_name: it.item_name.trim(),
        category: it.category.trim(),
        unit: it.unit,
        qty: Number(it.qty),
        unit_price: Number(it.unit_price),
        line_total: lineTotal(it),
        branch_splits: [],
      }));
      const { error: itemsErr } = await supabase.from('purchase_items').insert(itemRows);
      if (itemsErr) throw itemsErr;

      // Remember categories & products
      const newCats = new Set();
      const newProds = new Map();
      form.items.forEach((it) => {
        newCats.add(it.category.trim());
        newProds.set(it.item_name.trim(), it.category.trim());
      });

      for (const c of newCats) {
        await supabase.from('grn_catalog').upsert(
          { kind: 'category', name: c, category_name: null },
          { onConflict: 'kind,name,category_name' }
        );
      }
      for (const [name, cat] of newProds.entries()) {
        await supabase.from('grn_catalog').upsert(
          { kind: 'product', name, category_name: cat },
          { onConflict: 'kind,name,category_name' }
        );
      }

      // Add to warehouse for linked products
      for (const it of form.items) {
        if (!it.product_id) continue;

        const qty = Number(it.qty || 0);
        if (!qty || qty <= 0) continue;

        const { data: existing } = await supabase
          .from('warehouse_stock')
          .select('id, qty')
          .eq('product_id', it.product_id)
          .maybeSingle();

        if (existing) {
          const newQty = Number(existing.qty) + qty;
          await supabase
            .from('warehouse_stock')
            .update({ qty: newQty, updated_at: new Date().toISOString() })
            .eq('id', existing.id);
        } else {
          await supabase.from('warehouse_stock').insert({
            product_id: it.product_id,
            qty,
          });
        }

        await supabase.from('stock_movements').insert({
          product_id: it.product_id,
          product_name: it.item_name,
          from_location: 'purchase',
          to_location: 'warehouse',
          qty,
          reason: 'GRN received',
          reference: grnNumber,
        });
      }

      resetForm();
      setShowForm(false);
      await loadData();
    } catch (err) {
      console.error(err);
      setError('Failed to save GRN: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (purchase) => {
    if (!confirm(`Delete ${purchase.grn_number}? Stock will NOT be reversed.`)) return;
    const { error: err } = await supabase.from('purchases').delete().eq('id', purchase.id);
    if (err) return alert('Delete failed: ' + err.message);
    await loadData();
  };

  // Dropdown helpers
  const productsForCategory = (category) => {
    const cat = (category || '').trim();
    if (!cat) return [];
    const fromCatalog = catalog.products.filter((p) => p.category_name === cat).map((p) => p.name);
    const fromProducts = products.filter((p) => p.category === cat).map((p) => p.name);
    return Array.from(new Set([...fromCatalog, ...fromProducts]));
  };

  const categorySuggestions = useMemo(() => {
    const fromCatalog = catalog.categories;
    const fromProducts = products.map((p) => p.category);
    return Array.from(new Set([...fromCatalog, ...fromProducts].filter(Boolean)));
  }, [catalog, products]);

  return (
    <div className="admin-root">
      <AdminSidebar />

      <main className="admin-main">
        <header className="admin-header">
          <div>
            <h2>Purchases / GRN</h2>
            <p>New purchases go to the warehouse — distribute to branches from Products & Stock</p>
          </div>
          <button className="admin-refresh-btn" onClick={() => { resetForm(); setShowForm((s) => !s); }}>
            {showForm ? '✕ Close' : '➕ New GRN'}
          </button>
        </header>

        <section className="admin-content">
          {showForm && (
            <div className="grn-form-card glass-light">
              <h3>New Goods Received Note</h3>
              <form onSubmit={handleSave} className="grn-form">
                <div className="grn-grid">
                  <div className="grn-field"><label>Supplier Name</label><input value={form.supplier_name} onChange={(e) => setForm({ ...form, supplier_name: e.target.value })} /></div>
                  <div className="grn-field"><label>Supplier Phone</label><input value={form.supplier_phone} onChange={(e) => setForm({ ...form, supplier_phone: e.target.value })} /></div>
                  <div className="grn-field"><label>Invoice No</label><input value={form.invoice_no} onChange={(e) => setForm({ ...form, invoice_no: e.target.value })} /></div>
                  <div className="grn-field"><label>Purchase Date</label><input type="date" value={form.purchase_date} onChange={(e) => setForm({ ...form, purchase_date: e.target.value })} /></div>
                </div>
                <div className="grn-field"><label>Notes</label><input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></div>

                <div className="grn-items-header">
                  <h4>Items</h4>
                  <button type="button" className="filter-reset" onClick={addItem}>➕ Add Item</button>
                </div>

                <div className="grn-items">
                  {form.items.map((it) => {
                    const productNames = productsForCategory(it.category);
                    return (
                      <div key={it.key} className="grn-item-block">
                        <div className="grn-item-row">
                          <div className="grn-field small">
                            <label>Category</label>
                            <input
                              list={`cat-list-${it.key}`}
                              value={it.category}
                              onChange={(e) => updateCategory(it.key, e.target.value)}
                              placeholder="e.g. Snacks"
                            />
                            <datalist id={`cat-list-${it.key}`}>
                              {categorySuggestions.map((c) => <option key={c} value={c} />)}
                            </datalist>
                          </div>
                          <div className="grn-field">
                            <label>Product / Item Name</label>
                            <input
                              list={`prod-list-${it.key}`}
                              value={it.item_name}
                              onChange={(e) => updateItem(it.key, 'item_name', e.target.value)}
                              placeholder={it.category ? `Items in ${it.category}` : 'Pick a category first'}
                            />
                            <datalist id={`prod-list-${it.key}`}>
                              {productNames.map((n) => <option key={n} value={n} />)}
                            </datalist>
                          </div>
                          <div className="grn-field small">
                            <label>Link to product</label>
                            <select value={it.product_id} onChange={(e) => pickProduct(it.key, e.target.value)}>
                              <option value="">— Not linked —</option>
                              {products.filter((p) => !it.category || p.category === it.category).map((p) => (
                                <option key={p.id} value={p.id}>{p.name}</option>
                              ))}
                            </select>
                          </div>
                          <div className="grn-field tiny">
                            <label>Unit</label>
                            <select value={it.unit} onChange={(e) => updateItem(it.key, 'unit', e.target.value)}>
                              {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                            </select>
                          </div>
                          <div className="grn-field tiny"><label>Qty</label><input type="number" min="0" step="0.01" value={it.qty} onChange={(e) => updateItem(it.key, 'qty', e.target.value)} /></div>
                          <div className="grn-field small"><label>Unit Price</label><input type="number" min="0" step="0.01" value={it.unit_price} onChange={(e) => updateItem(it.key, 'unit_price', e.target.value)} /></div>
                          <div className="grn-line-total"><label>Total</label><span>Rs. {lineTotal(it).toFixed(2)}</span></div>
                          <button type="button" className="grn-remove" onClick={() => removeItem(it.key)}>✕</button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="grn-total-row"><span>Grand Total</span><strong>Rs. {grandTotal.toFixed(2)}</strong></div>
                {error && <p className="error">{error}</p>}
                <div className="grn-form-actions">
                  <button type="button" className="filter-reset" onClick={() => { resetForm(); setShowForm(false); }} disabled={saving}>Cancel</button>
                  <button type="submit" className="admin-refresh-btn" disabled={saving}>{saving ? 'Saving…' : '💾 Save GRN'}</button>
                </div>
              </form>
            </div>
          )}

          <div className="grn-list">
            {purchases.length === 0 ? (
              <div className="empty-small">No purchases recorded yet</div>
            ) : (
              purchases.map((p) => {
                const items = purchaseItems[p.id] || [];
                const isOpen = expandedId === p.id;
                return (
                  <div key={p.id} className="grn-card glass-light">
                    <div className="grn-card-header" onClick={() => setExpandedId(isOpen ? null : p.id)}>
                      <div className="grn-card-left">
                        <span className="grn-number">{p.grn_number}</span>
                        <span className="grn-supplier">{p.supplier_name || '—'}</span>
                        <span className="grn-date">{p.purchase_date}</span>
                      </div>
                      <div className="grn-card-right">
                        <span className="grn-total-badge">Rs. {Number(p.total_amount).toFixed(2)}</span>
                        <span className="grn-chevron">{isOpen ? '▲' : '▼'}</span>
                      </div>
                    </div>
                    {isOpen && (
                      <div className="grn-card-body">
                        <table className="grn-items-table">
                          <thead><tr><th>Item</th><th>Category</th><th>Qty</th><th>Unit Price</th><th>Total</th></tr></thead>
                          <tbody>
                            {items.map((it) => (
                              <tr key={it.id}>
                                <td>{it.item_name}</td>
                                <td>{it.category}</td>
                                <td>{it.qty} {it.unit}</td>
                                <td>Rs. {Number(it.unit_price).toFixed(2)}</td>
                                <td>Rs. {Number(it.line_total).toFixed(2)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        <div className="grn-card-actions">
                          <button className="grn-delete" onClick={() => handleDelete(p)}>🗑 Delete GRN</button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </section>
      </main>
    </div>
  );
}