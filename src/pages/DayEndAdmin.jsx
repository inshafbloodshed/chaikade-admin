import { useState, useEffect, useCallback, useMemo } from 'react';
import { supabase } from '../lib/supabase';
import AdminSidebar from '../components/AdminSidebar';
import { getProfile } from '../lib/auth';

export default function DayEndAdmin() {
  const [dayEnds, setDayEnds] = useState([]);
  const [profile, setProfile] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [loading, setLoading] = useState(true);

  const [detail, setDetail] = useState(null);
  const [verifyData, setVerifyData] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const loadDayEnds = useCallback(async () => {
    setLoading(true);
    const currentProfile = await getProfile(true);
    setProfile(currentProfile);
    let query = supabase
      .from('day_end')
      .select('*')
      .order('created_at', { ascending: true });
    if (currentProfile?.role === 'franchise_admin') {
      query = query.eq('branch_type', currentProfile.branch);
    }
    const { data, error } = await query;
    if (error) console.error(error.message);
    setDayEnds(data || []);
    setLoading(false);
  }, []);

  useEffect(() => {
    loadDayEnds();
  }, [loadDayEnds]);

  const numberedDayEnds = useMemo(() => {
    const sorted = [...dayEnds].sort(
      (a, b) => new Date(a.created_at) - new Date(b.created_at)
    );
    return sorted.map((d, idx) => ({
      ...d,
      day_number: d.day_number ?? idx + 1,
    }));
  }, [dayEnds]);

  const loadDetail = useCallback(async (id) => {
    if (!id) {
      setDetail(null);
      setVerifyData(null);
      return;
    }

    setDetailLoading(true);
    setDetail(null);
    setVerifyData(null);

    let dayEndQuery = supabase
      .from('day_end')
      .select('*')
      .eq('id', id);
    if (profile?.role === 'franchise_admin') {
      dayEndQuery = dayEndQuery.eq('branch_type', profile.branch);
    }
    const { data: de, error: deErr } = await dayEndQuery.single();
    if (deErr) {
      console.error(deErr.message);
      setDetailLoading(false);
      return;
    }
    setDetail(de);

    const branch = de.branch_type || 'main';
    const [{ data: bs }, { data: prods }, { data: wastage }] =
      await Promise.all([
        supabase
          .from('branch_stock')
          .select('*, products(name, category, min_qty)')
          .eq('branch_type', branch),
        supabase.from('products').select('id, name, category, min_qty, is_raw'),
        supabase
          .from('wastage')
          .select('*')
          .eq('branch_type', branch)
          .gte('created_at', new Date(de.day_date + 'T00:00:00').toISOString())
          .lte('created_at', new Date(de.day_date + 'T23:59:59.999').toISOString()),
      ]);

    const stockByProduct = {};
    (bs || []).forEach((s) => {
      stockByProduct[s.product_id] = s.qty;
    });

    const prodByName = {};
    (prods || []).forEach((p) => {
      if (p.name) prodByName[p.name.toLowerCase().trim()] = p;
    });

    const findProduct = (itemName) => {
      const name = (itemName || '').toLowerCase().trim();
      if (!name) return null;
      if (prodByName[name]) return prodByName[name];
      const singular = name.replace(/(es|s)$/, '');
      if (prodByName[singular]) return prodByName[singular];
      return (
        (prods || []).find((p) => {
          const pn = (p.name || '').toLowerCase();
          return pn.includes(name) || name.includes(pn);
        }) || null
      );
    };

    const manualSnapshot = de.manual_snapshot || [];
    const comparison = manualSnapshot.map((m) => {
      const matched = findProduct(m.item_name);
      const actualQty = matched ? (stockByProduct[matched.id] ?? 0) : null;
      return {
        item_name: m.item_name,
        cashier_qty: Number(m.qty) || 0,
        actual_qty: actualQty,
        diff: actualQty !== null ? (Number(m.qty) || 0) - actualQty : null,
        product_id: matched?.id || null,
        matched_name: matched?.name || null,
      };
    });

    setVerifyData({
      branch,
      stockByProduct,
      productList: prods || [],
      wastage,
      comparison,
    });
    setDetailLoading(false);
  }, [profile]);

  const handleSelect = (id) => {
    setSelectedId(id);
    loadDetail(id);
  };

  const handleBackToList = () => {
    setSelectedId(null);
    setDetail(null);
    setVerifyData(null);
  };

  const selectedDayNumber = useMemo(() => {
    const found = numberedDayEnds.find((d) => d.id === detail?.id);
    return found?.day_number || null;
  }, [numberedDayEnds, detail]);

  const hasSelection = !!selectedId;

  return (
    <div className="admin-root">
      <AdminSidebar />

      <main className="admin-main">
        <header className="admin-header">
          <div>
            <h2>Day End Reports</h2>
            <p>
              {profile?.role === 'franchise_admin'
                ? 'Day-end submissions from your franchise cashiers'
                : 'Submitted by cashier — sales, expenses, wastage, verification'}
            </p>
          </div>
        </header>

        <section className="admin-content">
          {loading ? (
            <div className="empty-small">Loading day ends…</div>
          ) : numberedDayEnds.length === 0 ? (
            <div className="empty-small">No Day End records yet</div>
          ) : (
            <div
              className={`dayend-admin-layout ${
                hasSelection ? 'has-selection' : ''
              }`}
            >
              {/* List — hidden on mobile when a day is selected */}
              <div className="dayend-list">
                {[...numberedDayEnds].reverse().map((de) => {
                  const active = selectedId === de.id;
                  return (
                    <div
                      key={de.id}
                      className={`dayend-item glass-light ${
                        active ? 'dayend-selected' : ''
                      }`}
                      onClick={() => handleSelect(de.id)}
                    >
                      <div className="dayend-item-header">
                        <span className="dayend-day-badge">
                          Day {de.day_number}
                        </span>
                        <span className="dayend-date">{de.day_date}</span>
                        <span className="dayend-branch">
                          {de.branch_type || 'main'}
                        </span>
                      </div>
                      <div className="dayend-item-sales">
                        Rs. {Number(de.total_sales).toFixed(2)}
                      </div>
                      <div className="dayend-item-meta">
                        Cash in drawer: Rs.{' '}
                        {Number(de.cash_in_drawer).toFixed(2)}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Detail — only ONE day shown at a time */}
              <div className="dayend-detail">
                {!selectedId ? (
                  <div className="dayend-empty glass-light">
                    <span className="dayend-empty-icon">📋</span>
                    <h3>Select a Day End</h3>
                    <p>Click on a day from the list to view its details</p>
                  </div>
                ) : detailLoading ? (
                  <div className="dayend-empty glass-light">
                    <span className="dayend-empty-icon">⏳</span>
                    <h3>Loading details…</h3>
                  </div>
                ) : detail ? (
                  <>
                    {/* Mobile-only back link to day list */}
                    <button
                      className="dayend-back-mobile"
                      onClick={handleBackToList}
                    >
                      ← All Day Ends
                    </button>

                    <div className="de-detail-header glass-light">
                      <div>
                        <h3>
                          Day {selectedDayNumber} — {detail.day_date}
                        </h3>
                        <p className="de-detail-sub">
                          {detail.branch_type || 'main'} · submitted{' '}
                          {new Date(detail.created_at).toLocaleString()}
                        </p>
                      </div>
                      <span className="de-branch-tag">
                        {detail.branch_type || 'main'}
                      </span>
                    </div>

                    <div
                      className="stat-grid"
                      style={{ gridTemplateColumns: 'repeat(4, 1fr)' }}
                    >
                      <div className="stat-card glass-light">
                        <span className="stat-icon">💰</span>
                        <span className="stat-label">Total Sales</span>
                        <span className="stat-value orange">
                          Rs. {Number(detail.total_sales).toFixed(2)}
                        </span>
                      </div>
                      <div className="stat-card glass-light">
                        <span className="stat-icon">💵</span>
                        <span className="stat-label">Cash in Drawer</span>
                        <span className="stat-value">
                          Rs. {Number(detail.cash_in_drawer).toFixed(2)}
                        </span>
                      </div>
                      <div className="stat-card glass-light">
                        <span className="stat-icon">📉</span>
                        <span className="stat-label">Petty Spent</span>
                        <span className="stat-value red">
                          Rs. {Number(detail.petty_cash_spent).toFixed(2)}
                        </span>
                      </div>
                      <div className="stat-card glass-light">
                        <span className="stat-icon">⚠️</span>
                        <span className="stat-label">Wastage Qty</span>
                        <span className="stat-value red">
                          {detail.total_wastage_qty}
                        </span>
                      </div>
                    </div>

                    {detail.sales_breakdown &&
                      Object.keys(detail.sales_breakdown).length > 0 && (
                        <div className="panel glass-light">
                          <div className="panel-header">
                            <h4>💰 Sales by Payment Method</h4>
                          </div>
                          <div className="list">
                            {Object.entries(detail.sales_breakdown).map(
                              ([method, info]) => (
                                <div key={method} className="list-row">
                                  <span className="list-name">{method}</span>
                                  <span className="list-qty">
                                    {info.count} orders
                                  </span>
                                  <span className="list-revenue">
                                    Rs. {Number(info.amount).toFixed(2)}
                                  </span>
                                </div>
                              )
                            )}
                          </div>
                        </div>
                      )}

                    <div className="panel glass-light">
                      <div className="panel-header">
                        <h4>⚠️ Wastage</h4>
                      </div>
                      {!detail.wastage_snapshot ||
                      detail.wastage_snapshot.length === 0 ? (
                        <div className="empty-small">No wastage recorded</div>
                      ) : (
                        <div className="list">
                          {detail.wastage_snapshot.map((w, i) => (
                            <div key={i} className="list-row">
                              <span className="list-name">{w.product_name}</span>
                              <span className="list-qty">− {w.qty}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="panel glass-light">
                      <div className="panel-header">
                        <h4>📊 Manual Stock Verification</h4>
                        <span className="panel-hint">
                          Compare cashier's manual entry vs actual branch stock
                        </span>
                      </div>

                      {verifyData && verifyData.comparison.length > 0 ? (
                        <table className="verify-table">
                          <thead>
                            <tr>
                              <th>Item</th>
                              <th>Cashier Reported</th>
                              <th>Actual Stock</th>
                              <th>Difference</th>
                            </tr>
                          </thead>
                          <tbody>
                            {verifyData.comparison.map((c, i) => (
                              <tr
                                key={i}
                                className={
                                  c.diff !== null && c.diff !== 0
                                    ? 'mismatch'
                                    : 'match'
                                }
                              >
                                <td>
                                  {c.item_name}
                                  {c.matched_name &&
                                    c.matched_name !== c.item_name && (
                                      <span className="verify-matched">
                                        {' '}
                                        → {c.matched_name}
                                      </span>
                                    )}
                                </td>
                                <td>{c.cashier_qty}</td>
                                <td>
                                  {c.actual_qty === null ? '—' : c.actual_qty}
                                </td>
                                <td>
                                  {c.diff === null ? (
                                    <span className="verify-note">
                                      Not linked to a product
                                    </span>
                                  ) : c.diff === 0 ? (
                                    <span className="verify-ok">✓ Match</span>
                                  ) : (
                                    <span className="verify-bad">
                                      {c.diff > 0 ? '+' : ''}
                                      {c.diff}{' '}
                                      {c.diff > 0
                                        ? '(over-reported)'
                                        : '(under-reported)'}
                                    </span>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      ) : (
                        <div className="empty-small">No manual stock entries</div>
                      )}
                    </div>
                  </>
                ) : null}
              </div>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}