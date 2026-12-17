import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import AdminSidebar from '../components/AdminSidebar';

const CATEGORIES = ['Shorteats', 'Raw Materials'];
const UNITS = ['pcs', 'packet', 'box', 'kg', 'g', 'l', 'ml'];

const emptyRow = () => ({
  category: 'Shorteats',
  name: '',
  unit: 'pcs',
  qty: '',
  price: '',
});

export default function Purchases() {
  const navigate = useNavigate();

  const [products, setProducts] = useState([]);
  const [grnItems, setGrnItems] = useState([]);
  const [purchases, setPurchases] = useState([]);
  const [purchaseItems, setPurchaseItems] = useState({});
  const [branches, setBranches] = useState([{ key: 'main', label: 'Main Branch' }]);

  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [expandedId, setExpandedId] = useState(null);

  const [form, setForm] = useState({
    supplier_name: '',
    invoice_no: '',
    purchase_date: new Date().toISOString().slice(0, 10),
    destination: 'warehouse',
    notes: '',
  });

  // Current single item being typed
  const [current, setCurrent] = useState(emptyRow());
  // Items added to the GRN (ready to save)
  const [addedItems, setAddedItems] = useState([]);
  // Which added item is loaded for editing (null = new)
  const [editingIndex, setEditingIndex] = useState(null);
  // Prevent datalist from fighting the input value
  const suppressAutofill = useRef(false);

  const invoiceRef = useRef(null);

  // ---- Load data ----
  const loadData = useCallback(async () => {
    const [
      { data: prods },
      { data: grnMemory },
      { data: purs },
      { data: items },
      { data: cashiers },
      { data: franchiseBranches },
    ] = await Promise.all([
      supabase.from('products').select('*').order('name', { ascending: true }),
      supabase.from('grn_items').select('*').order('last_used_at', { ascending: false }),
      supabase.from('purchases').select('*').order('created_at', { ascending: false }),
      supabase.from('purchase_items').select('*'),
      supabase.from('cashiers').select('branch_type, location, name'),
      supabase.from('franchise_branches').select('branch_key, display_name').eq('active', true),
    ]);

    setProducts(prods || []);
    setGrnItems(grnMemory || []);
    setPurchases(purs || []);

    const grouped = {};
    (items || []).forEach((it) => {
      if (!grouped[it.purchase_id]) grouped[it.purchase_id] = [];
      grouped[it.purchase_id].push(it);
    });
    setPurchaseItems(grouped);

    const map = new Map([['main', 'Main Branch']]);
    (franchiseBranches || []).forEach((f) => {
      if (!map.has(f.branch_key)) map.set(f.branch_key, f.display_name);
    });
    (cashiers || []).forEach((c) => {
      const k = c.branch_type || 'main';
      if (k === 'main') return;
      if (!map.has(k)) map.set(k, `Franchise · ${c.location || c.name || k}`);
    });
    setBranches(Array.from(map.entries()).map(([key, label]) => ({ key, label })));
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // ---- Generate invoice ----
  const generateInvoice = async () => {
    const { data, error: err } = await supabase.rpc('generate_invoice_no');
    if (err) return `INV-${Date.now()}`;
    return data || `INV-${Date.now()}`;
  };

  const openNewForm = async () => {
    const inv = await generateInvoice();
    setForm({
      supplier_name: '',
      invoice_no: inv,
      purchase_date: new Date().toISOString().slice(0, 10),
      destination: 'warehouse',
      notes: '',
    });
    setAddedItems([]);
    setCurrent(emptyRow());
    setEditingIndex(null);
    setError('');
    setShowForm(true);
  };

  // ---- Suggestions per category ----
  const suggestionsFor = (category) => {
    return grnItems
      .filter((g) => g.category === category)
      .map((g) => g.name);
  };

  // ---- Remember a name to grn_items (create/update) ----
  const rememberItem = async (item) => {
    try {
      const existing = grnItems.find(
        (g) =>
          g.category === item.category &&
          g.name.toLowerCase() === item.name.toLowerCase()
      );

      if (existing) {
        await supabase
          .from('grn_items')
          .update({
            unit: item.unit,
            price: item.price,
            last_used_at: new Date().toISOString(),
          })
          .eq('id', existing.id);
      } else {
        await supabase.from('grn_items').insert({
          category: item.category,
          name: item.name,
          unit: item.unit,
          price: item.price,
        });
      }

      // Reload memory in the background so datalist updates immediately
      const { data } = await supabase
        .from('grn_items')
        .select('*')
        .order('last_used_at', { ascending: false });
      setGrnItems(data || []);
    } catch (err) {
      console.error('rememberItem failed:', err);
    }
  };

  // ---- Handle name input: type + auto-fill when matching memory ----
  const handleNameChange = (value) => {
    // If user is typing → update name only, no autofill yet
    setCurrent((prev) => ({ ...prev, name: value }));

    // Try to find an exact match on the typed value
    const match = grnItems.find(
      (g) =>
        g.category === current.category &&
        g.name.toLowerCase() === value.toLowerCase().trim()
    );

    if (match) {
      setCurrent((prev) => ({
        ...prev,
        name: value,
        unit: match.unit || prev.unit,
        price: String(match.price ?? prev.price),
      }));
    }
  };

  const lineTotal = (it) => Number(it.qty || 0) * Number(it.price || 0);

  // ---- Add or update item in the list ----
  const handleAddOrUpdateItem = async () => {
    if (!current.name.trim()) return setError('Product name is required');
    if (!Number(current.qty) || Number(current.qty) <= 0)
      return setError('Enter a valid quantity');
    if (Number(current.price) < 0) return setError('Enter a valid price');

    setError('');

    const normalized = {
      category: current.category,
      name: current.name.trim(),
      unit: current.unit,
      qty: Number(current.qty),
      price: Number(current.price),
    };

    // Save to memory immediately (so it's available next time)
    await rememberItem(normalized);

    setAddedItems((prev) => {
      if (editingIndex !== null) {
        const copy = [...prev];
        copy[editingIndex] = normalized;
        return copy;
      }
      return [...prev, normalized];
    });

    // Clear form
    setCurrent(emptyRow());
    setEditingIndex(null);
  };

  // ---- Load added item for editing ----
  const handleEditItem = (index) => {
    const item = addedItems[index];
    if (!item) return;
    setCurrent({
      category: item.category,
      name: item.name,
      unit: item.unit,
      qty: String(item.qty),
      price: String(item.price),
    });
    setEditingIndex(index);
    setError('');
  };

  // ---- Remove added item ----
  const handleRemoveItem = (index) => {
    setAddedItems((prev) => prev.filter((_, i) => i !== index));
    if (editingIndex === index) {
      setCurrent(emptyRow());
      setEditingIndex(null);
    } else if (editingIndex !== null && index < editingIndex) {
      setEditingIndex(editingIndex - 1);
    }
  };

  // ---- Totals ----
  const addedTotal = useMemo(
    () => addedItems.reduce((s, it) => s + lineTotal(it), 0),
    [addedItems]
  );
  const currentTotal = lineTotal(current);

  // ---- Save GRN ----
  const handleSave = async (e) => {
    e.preventDefault();
    setError('');

    if (!form.supplier_name.trim()) return setError('Supplier name is required');
    if (!form.invoice_no.trim()) return setError('Invoice number is required');
    if (addedItems.length === 0) return setError('Add at least one item');

    setSaving(true);
    try {
      const destination = form.destination || 'warehouse';

      // 1) Purchase header
      const { data: purchase, error: pErr } = await supabase
        .from('purchases')
        .insert({
          grn_number: form.invoice_no.trim(),
          supplier_name: form.supplier_name.trim(),
          purchase_date: form.purchase_date,
          branch_type: destination,
          total_amount: addedTotal,
          notes: form.notes.trim(),
          status: 'received',
        })
        .select()
        .single();
      if (pErr) throw pErr;

      // 2) Purchase items
      const itemRows = addedItems.map((it) => ({
        purchase_id: purchase.id,
        product_id: null,
        item_name: it.name,
        category: it.category,
        unit: it.unit,
        qty: it.qty,
        unit_price: it.price,
        line_total: it.qty * it.price,
      }));

      const { error: itemsErr } = await supabase.from('purchase_items').insert(itemRows);
      if (itemsErr) throw itemsErr;

      // 3) Update stock — warehouse OR branch
      for (const it of addedItems) {
        const prod = products.find(
          (p) => p.name.toLowerCase() === it.name.toLowerCase()
        );

        if (destination === 'warehouse') {
          if (prod) {
            const { data: wh } = await supabase
              .from('warehouse_stock')
              .select('id, qty')
              .eq('product_id', prod.id)
              .maybeSingle();

            if (wh) {
              await supabase
                .from('warehouse_stock')
                .update({ qty: Number(wh.qty) + it.qty, updated_at: new Date().toISOString() })
                .eq('id', wh.id);
            } else {
              await supabase.from('warehouse_stock').insert({ product_id: prod.id, qty: it.qty });
            }
          }
        } else if (prod) {
          const { data: bs } = await supabase
            .from('branch_stock')
            .select('id, qty')
            .eq('branch_type', destination)
            .eq('product_id', prod.id)
            .maybeSingle();

          if (bs) {
            await supabase
              .from('branch_stock')
              .update({ qty: Number(bs.qty) + it.qty, updated_at: new Date().toISOString() })
              .eq('id', bs.id);
          } else {
            await supabase.from('branch_stock').insert({
              branch_type: destination,
              product_id: prod.id,
              qty: it.qty,
            });
          }
        }

        await supabase.from('stock_movements').insert({
          product_id: prod?.id || null,
          product_name: it.name,
          from_location: 'purchase',
          to_location: destination,
          qty: it.qty,
          reason: `GRN ${form.invoice_no}`,
          reference: form.invoice_no,
        });
      }

      setShowForm(false);
      await loadData();
    } catch (err) {
      console.error(err);
      setError('Failed to save: ' + err.message);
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

  const destinationLabel = (key) => {
    if (key === 'warehouse') return '🏢 Warehouse';
    if (key === 'main') return '🏪 Main Branch';
    return '🏪 ' + (branches.find((b) => b.key === key)?.label || key);
  };

  return (
    <div className="admin-root">
      <AdminSidebar />

      <main className="admin-main">
        <header className="admin-header">
          <div>
            <h2>Purchases / GRN</h2>
            <p>Goods received — auto invoice, branch or warehouse</p>
          </div>
        </header>

        <section className="admin-content">
          {!showForm && (
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button className="admin-refresh-btn" onClick={openNewForm}>
                ➕ New GRN
              </button>
            </div>
          )}

          {showForm && (
            <div className="grn-form-mobile">
              <div className="grn-form-header glass-light">
                <h3>New Goods Received Note</h3>
                <button
                  type="button"
                  className="grn-close-x"
                  onClick={() => setShowForm(false)}
                >
                  ✕
                </button>
              </div>

              <form onSubmit={handleSave} className="grn-mobile-form">
                <div className="grn-mobile-card glass-light">
                  <div className="grn-info-grid">
                    <div className="grn-field">
                      <label>Supplier Name</label>
                      <input
                        value={form.supplier_name}
                        onChange={(e) => setForm({ ...form, supplier_name: e.target.value })}
                        placeholder="e.g. ABC Distributors"
                        required
                      />
                    </div>
                    <div className="grn-field">
                      <label>Invoice No (auto)</label>
                      <input ref={invoiceRef} value={form.invoice_no} readOnly />
                    </div>
                    <div className="grn-field">
                      <label>Purchase Date</label>
                      <input
                        type="date"
                        value={form.purchase_date}
                        onChange={(e) => setForm({ ...form, purchase_date: e.target.value })}
                      />
                    </div>
                    <div className="grn-field">
                      <label>Destination</label>
                      <select
                        value={form.destination}
                        onChange={(e) => setForm({ ...form, destination: e.target.value })}
                      >
                        <option value="warehouse">🏢 Warehouse</option>
                        {branches.map((b) => (
                          <option key={b.key} value={b.key}>🏪 {b.label}</option>
                        ))}
                      </select>
                    </div>
                    <div className="grn-field">
                      <label>Notes (optional)</label>
                      <input
                        value={form.notes}
                        onChange={(e) => setForm({ ...form, notes: e.target.value })}
                        placeholder="Any remarks"
                      />
                    </div>
                  </div>
                </div>

                {/* Single-item entry */}
                <div className="grn-item-entry glass-light">
                  <div className="grn-item-entry-head">
                    <h4>{editingIndex !== null ? `Edit Item #${editingIndex + 1}` : 'Add Item'}</h4>
                    {editingIndex !== null && (
                      <button
                        type="button"
                        className="grn-cancel-edit"
                        onClick={() => {
                          setCurrent(emptyRow());
                          setEditingIndex(null);
                          setError('');
                        }}
                      >
                        ✕ Cancel
                      </button>
                    )}
                  </div>

                  <div className="grn-mobile-grid">
                    <div className="grn-field">
                      <label>Category</label>
                      <select
                        value={current.category}
                        onChange={(e) => {
                          setCurrent({
                            ...current,
                            category: e.target.value,
                            name: '',
                            price: '',
                          });
                        }}
                      >
                        {CATEGORIES.map((c) => (
                          <option key={c} value={c}>{c}</option>
                        ))}
                      </select>
                    </div>

                    <div className="grn-field" style={{ gridColumn: '1 / -1' }}>
                      <label>Product Name</label>
                      <input
                        list="grn-name-list"
                        value={current.name}
                        onChange={(e) => handleNameChange(e.target.value)}
                        placeholder="Type or pick from saved list"
                        required
                      />
                      <datalist id="grn-name-list">
                        {suggestionsFor(current.category).map((n) => (
                          <option key={n} value={n} />
                        ))}
                      </datalist>
                    </div>

                    <div className="grn-field">
                      <label>Unit</label>
                      <select
                        value={current.unit}
                        onChange={(e) => setCurrent({ ...current, unit: e.target.value })}
                      >
                        {UNITS.map((u) => (
                          <option key={u} value={u}>{u}</option>
                        ))}
                      </select>
                    </div>

                    <div className="grn-field">
                      <label>Qty</label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={current.qty}
                        onChange={(e) => setCurrent({ ...current, qty: e.target.value })}
                        placeholder="0"
                        required
                      />
                    </div>

                    <div className="grn-field">
                      <label>Price (Rs.)</label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={current.price}
                        onChange={(e) => setCurrent({ ...current, price: e.target.value })}
                        placeholder="0.00"
                        required
                      />
                    </div>

                    <div className="grn-line-total-box" style={{ gridColumn: '1 / -1' }}>
                      <span>Line Total</span>
                      <strong>Rs. {currentTotal.toFixed(2)}</strong>
                    </div>
                  </div>

                  <button
                    type="button"
                    className="grn-add-item-btn"
                    onClick={handleAddOrUpdateItem}
                  >
                    {editingIndex !== null ? '💾 Update Item' : '➕ Add Item to List'}
                  </button>
                </div>

                {/* Added items */}
                {addedItems.length > 0 && (
                  <div className="grn-added-list">
                    <div className="grn-added-title">
                      <h4>Added Items ({addedItems.length})</h4>
                    </div>
                    {addedItems.map((it, idx) => (
                      <div
                        key={idx}
                        className={`grn-added-item glass-light ${
                          editingIndex === idx ? 'grn-editing' : ''
                        }`}
                      >
                        <div className="grn-added-row">
                          <div className="grn-added-name">{it.name}</div>
                          <div className="grn-added-total">Rs. {lineTotal(it).toFixed(2)}</div>
                        </div>
                        <div className="grn-added-meta">
                          <span>{it.category}</span>
                          <span>{it.qty} {it.unit}</span>
                          <span>@ Rs. {it.price.toFixed(2)}</span>
                        </div>
                        <div className="grn-added-actions">
                          <button
                            type="button"
                            className="grn-mini-btn edit"
                            onClick={() => handleEditItem(idx)}
                          >
                            ✏️ Edit
                          </button>
                          <button
                            type="button"
                            className="grn-mini-btn delete"
                            onClick={() => handleRemoveItem(idx)}
                          >
                            🗑 Remove
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {error && <p className="error">{error}</p>}

                <div className="grn-sticky-footer">
                  <div className="grn-sticky-total">
                    <span>Total</span>
                    <strong>Rs. {addedTotal.toFixed(2)}</strong>
                  </div>
                  <div className="grn-sticky-actions">
                    <button
                      type="button"
                      className="clear-btn"
                      onClick={() => setShowForm(false)}
                      disabled={saving}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="admin-refresh-btn"
                      disabled={saving || addedItems.length === 0}
                    >
                      {saving ? 'Saving…' : '💾 Save GRN'}
                    </button>
                  </div>
                </div>
              </form>
            </div>
          )}

          {/* Saved list */}
          {!showForm && (
            <>
              {purchases.length === 0 ? (
                <div className="empty-small">
                  No purchases yet — click <strong>➕ New GRN</strong>
                </div>
              ) : (
                <div className="grn-list">
                  {purchases.map((p) => {
                    const items = purchaseItems[p.id] || [];
                    const isOpen = expandedId === p.id;
                    return (
                      <div
                        key={p.id}
                        className={`grn-card glass-light ${isOpen ? 'grn-open' : ''}`}
                      >
                        <div
                          className="grn-card-header"
                          onClick={() => setExpandedId(isOpen ? null : p.id)}
                        >
                          <div className="grn-card-left">
                            <span className="grn-number">{p.grn_number}</span>
                            <span className="grn-supplier">{p.supplier_name || '—'}</span>
                            <span className="grn-date">{p.purchase_date}</span>
                            <span className="grn-branch">{destinationLabel(p.branch_type)}</span>
                          </div>
                          <div className="grn-card-right">
                            <span className="grn-total-badge">
                              Rs. {Number(p.total_amount).toFixed(2)}
                            </span>
                            <span className="grn-chevron">{isOpen ? '▲' : '▼'}</span>
                          </div>
                        </div>

                        {isOpen && (
                          <div className="grn-card-body">
                            <div className="grn-detail-meta">
                              <div><span>Invoice</span><strong>{p.grn_number}</strong></div>
                              <div><span>Supplier</span><strong>{p.supplier_name || '—'}</strong></div>
                              <div><span>Date</span><strong>{p.purchase_date}</strong></div>
                              <div><span>Destination</span><strong>{destinationLabel(p.branch_type)}</strong></div>
                              {p.notes && <div><span>Notes</span><strong>{p.notes}</strong></div>}
                            </div>

                            <table className="grn-items-table">
                              <thead>
                                <tr>
                                  <th>Item</th>
                                  <th>Category</th>
                                  <th>Qty</th>
                                  <th>Unit Price</th>
                                  <th>Total</th>
                                </tr>
                              </thead>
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
                              <tfoot>
                                <tr>
                                  <td colSpan={4} style={{ textAlign: 'right', fontWeight: 800 }}>
                                    Grand Total
                                  </td>
                                  <td style={{ fontWeight: 800, color: '#ff6b1a' }}>
                                    Rs. {Number(p.total_amount).toFixed(2)}
                                  </td>
                                </tr>
                              </tfoot>
                            </table>

                            <div className="grn-card-actions">
                              <button
                                className="grn-delete"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDelete(p);
                                }}
                              >
                                🗑 Delete GRN
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </section>
      </main>
    </div>
  );
}