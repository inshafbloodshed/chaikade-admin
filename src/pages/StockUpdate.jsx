import { useState, useEffect, useCallback } from 'react';
import { supabase } from '../lib/supabase';
import AdminSidebar from '../components/AdminSidebar';

export default function StockUpdate() {
  const [branches, setBranches] = useState([{ key: 'main', label: 'Main Branch' }]);
  const [branch, setBranch] = useState('main');
  const [products, setProducts] = useState([]);
  const [stockMap, setStockMap] = useState({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  const loadData = useCallback(async () => {
    // branches
    const { data: cashiers } = await supabase.from('cashiers').select('branch_type, location, name');
    const map = new Map([['main', 'Main Branch']]);
    (cashiers || []).forEach((c) => {
      const k = c.branch_type || 'main';
      if (k === 'main') return;
      if (!map.has(k)) map.set(k, `Franchise · ${c.location || c.name || k}`);
    });
    setBranches(Array.from(map.entries()).map(([key, label]) => ({ key, label })));

    // products
    const { data: prods } = await supabase.from('products').select('*').order('name');
    setProducts(prods || []);
  }, []);

  const loadStock = useCallback(async (branchKey) => {
    const { data: stocks } = await supabase
      .from('branch_stock')
      .select('*')
      .eq('branch_type', branchKey);
    const map = {};
    (stocks || []).forEach((s) => { map[s.product_id] = s.qty; });
    setStockMap(map);
  }, []);

  useEffect(() => { loadData(); }, [loadData]);
  useEffect(() => { loadStock(branch); }, [branch, loadStock]);

  const setQty = (productId, value) => {
    setStockMap((prev) => ({ ...prev, [productId]: value }));
  };

  const handleSave = async () => {
    setSaving(true);
    setMessage('');
    try {
      for (const p of products) {
        const val = Number(stockMap[p.id] ?? 0);
        const existing = stockMap[p.id];

        // find current DB value
        const { data: row } = await supabase
          .from('branch_stock')
          .select('id, qty')
          .eq('branch_type', branch)
          .eq('product_id', p.id)
          .maybeSingle();

        const current = row?.qty ?? 0;
        if (current === val) continue;

        if (row) {
          await supabase
            .from('branch_stock')
            .update({ qty: val, updated_at: new Date().toISOString() })
            .eq('id', row.id);
        } else {
          await supabase
            .from('branch_stock')
            .insert({ branch_type: branch, product_id: p.id, qty: val });
        }

        await supabase.from('stock_updates').insert({
          branch_type: branch,
          product_id: p.id,
          product_name: p.name,
          prev_qty: current,
          new_qty: val,
          delta: val - current,
          reason: 'Manual stock update (admin)',
        });
      }
      setMessage('✅ Stock updated for ' + branch);
    } catch (err) {
      setMessage('❌ ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="admin-root">
      <AdminSidebar />

      <main className="admin-main">
        <header className="admin-header">
          <div>
            <h2>Stock Update</h2>
            <p>Update stock for a specific branch — changes reflect in cashier POS</p>
          </div>
          <select
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
            className="branch-select"
          >
            {branches.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}
          </select>
        </header>

        <section className="admin-content">
          {message && <div className="stock-message">{message}</div>}
          <div className="stock-update-grid">
            {products.map((p) => (
              <div key={p.id} className="stock-update-card glass-light">
                <div className="stock-update-info">
                  <div className="stock-update-name">{p.name}</div>
                  <div className="stock-update-cat">{p.category}</div>
                </div>
                <input
                  type="number"
                  min="0"
                  className="stock-update-input"
                  value={stockMap[p.id] ?? ''}
                  onChange={(e) => setQty(p.id, e.target.value)}
                  placeholder="0"
                />
              </div>
            ))}
          </div>
          <div className="stock-update-actions">
            <button className="admin-refresh-btn" onClick={handleSave} disabled={saving}>
              {saving ? 'Saving…' : '💾 Save Stock Update'}
            </button>
          </div>
        </section>
      </main>
    </div>
  );
}