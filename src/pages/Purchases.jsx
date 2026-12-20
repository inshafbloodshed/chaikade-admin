import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import AdminSidebar from '../components/AdminSidebar';
import { getProfile } from '../lib/auth';
import { getCurrentBusinessDate } from '../lib/businessDay';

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
  const [profile, setProfile] = useState(null);

  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [modalPurchase, setModalPurchase] = useState(null);

  const [form, setForm] = useState({
    supplier_name: '',
    invoice_no: '',
    purchase_date: getCurrentBusinessDate(),
    destination: 'warehouse',
    notes: '',
  });

  const [current, setCurrent] = useState(emptyRow());
  const [addedItems, setAddedItems] = useState([]);
  const [editingIndex, setEditingIndex] = useState(null);

  const [dropdownOpen, setDropdownOpen] = useState(false);
  const dropdownRef = useRef(null);
  const nameInputRef = useRef(null);

  // Close dropdown on outside click
  useEffect(() => {
    const handle = (e) => {
      if (!dropdownRef.current) return;
      if (!dropdownRef.current.contains(e.target)) setDropdownOpen(false);
    };
    document.addEventListener('mousedown', handle);
    document.addEventListener('touchstart', handle);
    return () => {
      document.removeEventListener('mousedown', handle);
      document.removeEventListener('touchstart', handle);
    };
  }, []);

  // Lock body scroll while modal open
  useEffect(() => {
    document.body.style.overflow = modalPurchase ? 'hidden' : '';
    return () => { document.body.style.overflow = ''; };
  }, [modalPurchase]);

  // ---- Load data ----
  const loadData = useCallback(async () => {
    const currentProfile = await getProfile(true);
    setProfile(currentProfile);
    const isFranchiseAdmin = currentProfile?.role === 'franchise_admin';
    const [
      { data: prods },
      { data: grnMemory },
      { data: purs },
      { data: cashiers },
      { data: franchiseBranches },
    ] = await Promise.all([
      supabase.from('products').select('*').order('name', { ascending: true }),
      supabase.from('grn_items').select('*').order('last_used_at', { ascending: false }),
      isFranchiseAdmin
        ? supabase
            .from('purchases')
            .select('*')
            .eq('branch_type', currentProfile.branch)
            .order('created_at', { ascending: false })
        : supabase.from('purchases').select('*').order('created_at', { ascending: false }),
      isFranchiseAdmin
        ? supabase
            .from('cashiers')
            .select('branch_type, location, name')
            .eq('branch_type', currentProfile.branch)
        : supabase.from('cashiers').select('branch_type, location, name'),
      isFranchiseAdmin
        ? Promise.resolve({ data: [] })
        : supabase.from('franchise_branches').select('branch_key, display_name').eq('active', true),
    ]);

    let items = [];
    if (purs?.length) {
      let itemsQuery = supabase.from('purchase_items').select('*');
      if (isFranchiseAdmin) {
        itemsQuery = itemsQuery.in('purchase_id', purs.map((purchase) => purchase.id));
      }
      const { data, error: itemsError } = await itemsQuery;
      if (itemsError) throw itemsError;
      items = data || [];
    }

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
    if (isFranchiseAdmin) {
      map.set(currentProfile.branch, currentProfile.location || currentProfile.branch);
    }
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

  useEffect(() => { loadData(); }, [loadData]);

  // ---- Invoice generator ----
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
      purchase_date: getCurrentBusinessDate(),
      destination:
        profile?.role === 'franchise_admin' ? profile.branch : 'warehouse',
      notes: '',
    });
    setAddedItems([]);
    setCurrent(emptyRow());
    setEditingIndex(null);
    setDropdownOpen(false);
    setError('');
    setShowForm(true);
  };

  // ---- Suggestions per category ----
  const suggestions = useMemo(() => {
    const cat = current.category;
    const q = (current.name || '').toLowerCase().trim();
    const fromMemory = grnItems
      .filter((g) => g.category === cat)
      .map((g) => ({ name: g.name, unit: g.unit, price: g.price }));

    const map = new Map();
    fromMemory.forEach((it) => {
      const key = it.name.toLowerCase();
      if (!map.has(key)) map.set(key, it);
    });
    const list = Array.from(map.values());
    if (!q) return list;
    return list.filter((it) => it.name.toLowerCase().includes(q));
  }, [grnItems, current.category, current.name]);

  // ---- Remember item ----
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

      const { data } = await supabase
        .from('grn_items')
        .select('*')
        .order('last_used_at', { ascending: false });
      setGrnItems(data || []);
    } catch (err) {
      console.error('rememberItem failed:', err);
    }
  };

  // ---- Name input ----
  const handleNameChange = (value) => {
    setCurrent((prev) => ({ ...prev, name: value }));
    setDropdownOpen(true);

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

  const handlePickSuggestion = (s) => {
    setCurrent((prev) => ({
      ...prev,
      name: s.name,
      unit: s.unit || prev.unit,
      price: String(s.price ?? prev.price),
    }));
    setDropdownOpen(false);
    setTimeout(() => {
      const qtyInput = document.querySelector('.grn-qty-input');
      if (qtyInput) qtyInput.focus();
    }, 60);
  };

  const lineTotal = (it) => Number(it.qty || 0) * Number(it.price || 0);

  // ---- Add/Update item ----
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

    await rememberItem(normalized);

    setAddedItems((prev) => {
      if (editingIndex !== null) {
        const copy = [...prev];
        copy[editingIndex] = normalized;
        return copy;
      }
      return [...prev, normalized];
    });

    setCurrent(emptyRow());
    setEditingIndex(null);
    setDropdownOpen(false);
  };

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
    setDropdownOpen(false);
  };

  const handleRemoveItem = (index) => {
    setAddedItems((prev) => prev.filter((_, i) => i !== index));
    if (editingIndex === index) {
      setCurrent(emptyRow());
      setEditingIndex(null);
    } else if (editingIndex !== null && index < editingIndex) {
      setEditingIndex(editingIndex - 1);
    }
  };

  const addedTotal = useMemo(
    () => addedItems.reduce((s, it) => s + lineTotal(it), 0),
    [addedItems]
  );
  const currentTotal = lineTotal(current);

  // ---- Find or create a product (name match, case-insensitive) ----
  const findProductByName = (name) => {
    const lower = name.toLowerCase();
    return products.find((p) => (p.name || '').toLowerCase() === lower) || null;
  };

  // ---- Apply stock update for one item based on destination + category ----
  const applyStockForItem = async (item, destination) => {
    let prod = findProductByName(item.name);

    // 1) Ensure a product row exists (product catalog)
    //    - is_raw for POS hide: Raw Materials = true, Shorteats = false
    const isRaw = item.category === 'Raw Materials';

    if (!prod) {
      const { data: created, error: cErr } = await supabase
        .from('products')
        .insert({
          branch_type: destination === 'warehouse' ? 'main' : destination,
          name: item.name,
          category: item.category,
          price: item.price,
          qty: 0,
          min_qty: 5,
          is_raw: isRaw,
        })
        .select()
        .single();
      if (cErr) throw cErr;
      prod = created;

      if (destination === 'warehouse') {
        const { error: warehouseError } = await supabase
          .from('warehouse_stock')
          .insert({ product_id: prod.id, qty: 0 });
        if (warehouseError) throw warehouseError;
      }
    } else {
      // If the product exists but its category/is_raw differs → align it
      const needsUpdate =
        prod.category !== item.category || !!prod.is_raw !== isRaw;
      if (needsUpdate) {
        await supabase
          .from('products')
          .update({
            category: item.category,
            is_raw: isRaw,
            updated_at: new Date().toISOString(),
          })
          .eq('id', prod.id);
      }
    }

    // 2) Where does the stock go?
    if (destination === 'warehouse') {
      // Only warehouse — no cashier change
      const { data: wh } = await supabase
        .from('warehouse_stock')
        .select('id, qty')
        .eq('product_id', prod.id)
        .maybeSingle();

      if (wh) {
        await supabase
          .from('warehouse_stock')
          .update({
            qty: Number(wh.qty) + item.qty,
            updated_at: new Date().toISOString(),
          })
          .eq('id', wh.id);
      } else {
        await supabase
          .from('warehouse_stock')
          .insert({ product_id: prod.id, qty: item.qty });
      }
    } else {
      // Branch destination (main or any franchise)
      const { data: bs } = await supabase
        .from('branch_stock')
        .select('id, qty')
        .eq('branch_type', destination)
        .eq('product_id', prod.id)
        .maybeSingle();

      if (bs) {
        await supabase
          .from('branch_stock')
          .update({
            qty: Number(bs.qty) + item.qty,
            updated_at: new Date().toISOString(),
          })
          .eq('id', bs.id);
      } else {
        await supabase.from('branch_stock').insert({
          branch_type: destination,
          product_id: prod.id,
          qty: item.qty,
        });
      }
    }

    // 3) Stock movement log
    await supabase.from('stock_movements').insert({
      product_id: prod.id,
      product_name: prod.name,
      from_location: 'purchase',
      to_location: destination,
      qty: item.qty,
      reason: `GRN ${form.invoice_no}`,
      reference: form.invoice_no,
    });

    return prod.id;
  };

  // ---- Save GRN ----
  const handleSave = async (e) => {
    e.preventDefault();
    setError('');

    if (!form.supplier_name.trim()) return setError('Supplier name is required');
    if (!form.invoice_no.trim()) return setError('Invoice number is required');
    if (addedItems.length === 0) return setError('Add at least one item');

    setSaving(true);
    try {
      const destination =
        profile?.role === 'franchise_admin'
          ? profile.branch
          : form.destination || 'warehouse';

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

      // 2) Apply each item → product exists? stock in warehouse/branch
      const purchaseItemRows = [];
      for (const it of addedItems) {
        const productId = await applyStockForItem(it, destination);

        purchaseItemRows.push({
          purchase_id: purchase.id,
          product_id: productId,
          item_name: it.name,
          category: it.category,
          unit: it.unit,
          qty: it.qty,
          unit_price: it.price,
          line_total: it.qty * it.price,
        });
      }

      const { error: itemsErr } = await supabase
        .from('purchase_items')
        .insert(purchaseItemRows);
      if (itemsErr) throw itemsErr;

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
    setModalPurchase(null);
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

        <section className={`admin-content ${showForm ? 'grn-form-open' : ''}`}>
          {!showForm && (
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button className="admin-refresh-btn" onClick={openNewForm}>
                ➕ New GRN
              </button>
            </div>
          )}

          {/* NEW GRN FORM */}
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
                      <input value={form.invoice_no} readOnly />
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
                      {profile?.role === 'franchise_admin' ? (
                        <input
                          value={destinationLabel(profile.branch)}
                          readOnly
                        />
                      ) : (
                        <select
                          value={form.destination}
                          onChange={(e) =>
                            setForm({ ...form, destination: e.target.value })
                          }
                        >
                          <option value="warehouse">🏢 Warehouse</option>
                          {branches.map((b) => (
                            <option key={b.key} value={b.key}>🏪 {b.label}</option>
                          ))}
                        </select>
                      )}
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
                          setDropdownOpen(false);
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
                          setDropdownOpen(false);
                        }}
                      >
                        {CATEGORIES.map((c) => (
                          <option key={c} value={c}>{c}</option>
                        ))}
                      </select>
                    </div>

                    <div
                      className="grn-field grn-product-field"
                      ref={dropdownRef}
                      style={{ gridColumn: '1 / -1', position: 'relative' }}
                    >
                      <label>Product Name</label>
                      <input
                        ref={nameInputRef}
                        value={current.name}
                        onChange={(e) => handleNameChange(e.target.value)}
                        onFocus={() => setDropdownOpen(true)}
                        placeholder={
                          current.category === 'Shorteats'
                            ? 'e.g. Chicken Roll'
                            : 'e.g. Onion'
                        }
                        autoComplete="off"
                      />

                      {dropdownOpen && (
                        <div className="grn-name-dropdown">
                          {suggestions.length > 0 ? (
                            <>
                              <div className="grn-dropdown-head">
                                {current.category} · {suggestions.length} saved
                              </div>
                              {suggestions.slice(0, 8).map((s) => (
                                <button
                                  key={s.name}
                                  type="button"
                                  className="grn-dropdown-item"
                                  onMouseDown={(e) => e.preventDefault()}
                                  onClick={() => handlePickSuggestion(s)}
                                >
                                  <div className="grn-drop-name">{s.name}</div>
                                  <div className="grn-drop-meta">
                                    {s.unit} · Rs. {Number(s.price).toFixed(2)}
                                  </div>
                                </button>
                              ))}
                              {suggestions.length > 8 && (
                                <div className="grn-dropdown-more">
                                  +{suggestions.length - 8} more — keep typing
                                </div>
                              )}
                            </>
                          ) : (
                            <div className="grn-dropdown-empty">
                              {current.name.trim() ? (
                                <>
                                  <strong>“{current.name.trim()}”</strong> isn't saved yet.
                                  <br />
                                  Fill unit &amp; price then tap <em>Add Item to List</em> — it will be saved.
                                </>
                              ) : (
                                <>
                                  No saved <strong>{current.category}</strong> products yet.
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      )}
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
                        className="grn-qty-input"
                        type="number"
                        min="0"
                        step="0.01"
                        value={current.qty}
                        onChange={(e) => setCurrent({ ...current, qty: e.target.value })}
                        placeholder="0"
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

          {/* SAVED GRN LIST */}
          {!showForm && (
            <>
              {purchases.length === 0 ? (
                <div className="empty-small">
                  No purchases yet — click <strong>➕ New GRN</strong>
                </div>
              ) : (
                <div className="grn-list-modern">
                  {purchases.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className="grn-modern-card glass-light"
                      onClick={() => setModalPurchase(p)}
                    >
                      <div className="grn-modern-left">
                        <div className="grn-modern-invoice">{p.grn_number}</div>
                        <div className="grn-modern-supplier">{p.supplier_name || '—'}</div>
                        <div className="grn-modern-meta">
                          <span className="grn-modern-chip">📅 {p.purchase_date}</span>
                          <span className="grn-modern-chip">
                            {destinationLabel(p.branch_type)}
                          </span>
                        </div>
                      </div>
                      <div className="grn-modern-right">
                        <div className="grn-modern-total">
                          Rs. {Number(p.total_amount).toFixed(2)}
                        </div>
                        <div className="grn-modern-view">View →</div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </section>
      </main>

      {/* GRN DETAIL MODAL */}
      {modalPurchase && (
        <div
          className="grn-modal-backdrop"
          onClick={() => setModalPurchase(null)}
        >
          <div className="grn-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="grn-modal-header">
              <div>
                <div className="grn-modal-eyebrow">Goods Received Note</div>
                <h3 className="grn-modal-invoice">{modalPurchase.grn_number}</h3>
              </div>
              <button
                type="button"
                className="grn-modal-close"
                onClick={() => setModalPurchase(null)}
              >
                ✕
              </button>
            </div>

            <div className="grn-modal-meta">
              <div><span>Supplier</span><strong>{modalPurchase.supplier_name || '—'}</strong></div>
              <div><span>Date</span><strong>{modalPurchase.purchase_date}</strong></div>
              <div><span>Destination</span><strong>{destinationLabel(modalPurchase.branch_type)}</strong></div>
              <div><span>Status</span><strong>{modalPurchase.status || 'received'}</strong></div>
              {modalPurchase.notes && (
                <div style={{ gridColumn: '1 / -1' }}>
                  <span>Notes</span>
                  <strong>{modalPurchase.notes}</strong>
                </div>
              )}
            </div>

            <div className="grn-modal-section-title">
              Items{' '}
              <span className="grn-modal-count">
                {(purchaseItems[modalPurchase.id] || []).length}
              </span>
            </div>

            <div className="grn-modal-items">
              {(purchaseItems[modalPurchase.id] || []).map((it) => (
                <div key={it.id} className="grn-modal-item">
                  <div className="grn-modal-item-main">
                    <div className="grn-modal-item-name">{it.item_name}</div>
                    <div className="grn-modal-item-cat">{it.category}</div>
                  </div>
                  <div className="grn-modal-item-qty">
                    {it.qty} {it.unit}
                    <div className="grn-modal-item-unit">
                      @ Rs. {Number(it.unit_price).toFixed(2)}
                    </div>
                  </div>
                  <div className="grn-modal-item-total">
                    Rs. {Number(it.line_total).toFixed(2)}
                  </div>
                </div>
              ))}
            </div>

            <div className="grn-modal-total-row">
              <span>Grand Total</span>
              <strong>Rs. {Number(modalPurchase.total_amount).toFixed(2)}</strong>
            </div>

            <div className="grn-modal-actions">
              <button
                type="button"
                className="grn-modal-btn delete"
                onClick={() => handleDelete(modalPurchase)}
              >
                🗑 Delete GRN
              </button>
              <button
                type="button"
                className="grn-modal-btn done"
                onClick={() => setModalPurchase(null)}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}