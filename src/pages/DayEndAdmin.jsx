import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { supabase } from '../lib/supabase';
import AdminSidebar from '../components/AdminSidebar';
import { getProfile } from '../lib/auth';
import { recipeAvailability, recipesForBranch } from '../lib/recipeStock';
import { fetchAllRows } from '../lib/fetchAllRows';
import { getBusinessDayTimestampRange, getCurrentBusinessDate } from '../lib/businessDay';
import './DayEndAdmin.css';

const localDate = (date = new Date()) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const monthStart = (date) => new Date(date.getFullYear(), date.getMonth(), 1);
const monthStartFromDateInput = (date) => {
  const [year, month] = date.split('-').map(Number);
  return new Date(year, month - 1, 1);
};

export default function DayEndAdmin() {
  const currentBusinessDate = getCurrentBusinessDate();
  const [dayEnds, setDayEnds] = useState([]);
  const [profile, setProfile] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [selectedDate, setSelectedDate] = useState(getCurrentBusinessDate);
  const [visibleMonth, setVisibleMonth] = useState(() =>
    monthStartFromDateInput(getCurrentBusinessDate())
  );
  const [branchFilter, setBranchFilter] = useState('all');
  const [branches, setBranches] = useState([{ key: 'main', label: 'Main Branch' }]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [isDetailOpen, setIsDetailOpen] = useState(false);

  const [detail, setDetail] = useState(null);
  const [verifyData, setVerifyData] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const detailRequest = useRef(0);

  const loadDayEnds = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const currentProfile = await getProfile(true);
      setProfile(currentProfile);
      let query = supabase
        .from('day_end')
        .select('*')
        .order('day_date', { ascending: false })
        .order('created_at', { ascending: false });
      let branchQuery = supabase
        .from('franchise_branches')
        .select('branch_key, display_name')
        .order('display_name');
      if (currentProfile?.role === 'franchise_admin') {
        query = query.eq('branch_type', currentProfile.branch);
        branchQuery = branchQuery.eq('branch_key', currentProfile.branch);
        setBranchFilter(currentProfile.branch);
      }

      const [
        { data: dayEndRows, error: dayEndError },
        { data: branchRows, error: branchError },
      ] = await Promise.all([query, branchQuery]);
      if (dayEndError) throw dayEndError;
      if (branchError) throw branchError;

      const branchMap = new Map([['main', 'Main Branch']]);
      (branchRows || []).forEach((branch) => {
        branchMap.set(branch.branch_key, branch.display_name || branch.branch_key);
      });
      (dayEndRows || []).forEach((dayEnd) => {
        const key = dayEnd.branch_type || 'main';
        if (!branchMap.has(key)) {
          branchMap.set(key, key === 'main' ? 'Main Branch' : `Franchise · ${key}`);
        }
      });
      setBranches(Array.from(branchMap.entries()).map(([key, label]) => ({ key, label })));
      setDayEnds(dayEndRows || []);
      const businessDate = getCurrentBusinessDate();
      const initialBranch = currentProfile?.role === 'franchise_admin'
        ? currentProfile.branch
        : 'all';
      const todayDayEnd = (dayEndRows || []).find((dayEnd) =>
        dayEnd.day_date === businessDate
        && (initialBranch === 'all' || (dayEnd.branch_type || 'main') === initialBranch)
      );
      setSelectedId(todayDayEnd?.id || null);
    } catch (error) {
      setLoadError(error.message || 'Unable to load Day End records.');
      setDayEnds([]);
    } finally {
      setLoading(false);
    }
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

  const matchingDayEnds = useMemo(
    () => numberedDayEnds
      .filter((dayEnd) =>
        dayEnd.day_date === selectedDate
        && (branchFilter === 'all' || (dayEnd.branch_type || 'main') === branchFilter)
      )
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at)),
    [numberedDayEnds, selectedDate, branchFilter]
  );

  const loadDetail = useCallback(async (id) => {
    const requestId = ++detailRequest.current;
    if (!id) {
      setDetail(null);
      setVerifyData(null);
      setDetailLoading(false);
      return;
    }

    setDetailLoading(true);
    setLoadError('');
    setDetail(null);
    setVerifyData(null);

    try {
      let dayEndQuery = supabase
      .from('day_end')
      .select('*')
      .eq('id', id);
      if (profile?.role === 'franchise_admin') {
        dayEndQuery = dayEndQuery.eq('branch_type', profile.branch);
      }
      const { data: de, error: deErr } = await dayEndQuery.single();
      if (requestId !== detailRequest.current) return;
      if (deErr) {
        setLoadError(`Unable to load Day End report: ${deErr.message}`);
        setDetailLoading(false);
        return;
      }
      setDetail(de);

      const branch = de.branch_type || 'main';
      const { startIso, endExclusiveIso } = getBusinessDayTimestampRange(de.day_date);
      const [
      { data: bs, error: stockError },
      { data: prods, error: productsError },
      { data: wastage, error: wastageError },
      { data: recipes, error: recipeError },
      ] = await Promise.all([
          supabase
            .from('branch_stock')
            .select('*, products(name, category, min_qty)')
            .eq('branch_type', branch),
          supabase.from('products').select('id, name, category, min_qty, is_raw'),
          supabase
            .from('wastage')
            .select('*')
            .eq('branch_type', branch)
            .gte('created_at', startIso)
            .lt('created_at', endExclusiveIso),
          fetchAllRows(() => supabase.rpc('get_stock_recipes', { p_branch: branch })
            .order('trigger_product_id').order('raw_product_id').order('source'))
            .then((data) => ({ data, error: null }), (error) => ({ data: null, error })),
        ]);
      if (requestId !== detailRequest.current) return;
      const verificationError = stockError || productsError || wastageError || recipeError;
      if (verificationError) {
        setLoadError(`Unable to load Day End verification details: ${verificationError.message}`);
        setDetailLoading(false);
        return;
      }

      const stockByProduct = {};
      (bs || []).forEach((s) => {
        stockByProduct[s.product_id] = s.qty;
      });
      const branchRecipes = recipesForBranch(recipes || [], branch);
      (prods || []).forEach((product) => {
        if (product.is_raw) return;
        const available = recipeAvailability(branchRecipes[String(product.id)], stockByProduct);
        if (available !== null) stockByProduct[product.id] = available;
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
        const matched = m.product_id
          ? (prods || []).find((p) => String(p.id) === String(m.product_id))
          : findProduct(m.item_name);
        const captured = Object.prototype.hasOwnProperty.call(m, 'expected_qty');
        const conflict = captured ? Boolean(m.recipe_conflict)
          : Boolean(matched && branchRecipes[String(matched.id)]?.some((rule) => rule.conflict));
        const actualQty = conflict || (captured && m.expected_qty == null)
          ? null : captured ? Number(m.expected_qty) : matched ? Number(stockByProduct[matched.id] ?? 0) : null;
        const cashierQty = m.qty === null || m.qty === undefined ? null : Number(m.qty);
        return {
          item_name: m.item_name,
          unit: m.unit || '',
          cashier_qty: cashierQty,
          actual_qty: actualQty,
          diff: actualQty !== null && cashierQty !== null ? Number((cashierQty - actualQty).toFixed(3)) : null,
          product_id: matched?.id || null,
          matched_name: matched?.name || null,
          captured,
          conflict,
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
    } catch (error) {
      if (requestId === detailRequest.current) {
        setLoadError(`Unable to load Day End details: ${error.message || 'Unexpected error'}`);
        setDetailLoading(false);
      }
    }
  }, [profile]);

  const handleSelect = (id) => {
    setIsDetailOpen(true);
    if (id === selectedId) return;
    detailRequest.current += 1;
    setSelectedId(id);
    setDetail(null);
    setVerifyData(null);
    setDetailLoading(false);
  };

  const selectedDayNumber = useMemo(() => {
    const found = numberedDayEnds.find((d) => d.id === detail?.id);
    return found?.day_number || null;
  }, [numberedDayEnds, detail]);

  useEffect(() => {
    if (selectedId) loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  useEffect(() => {
    if (!isDetailOpen) return undefined;
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setIsDetailOpen(false);
    };
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [isDetailOpen]);

  const calendarDays = useMemo(() => {
    const first = monthStart(visibleMonth);
    const mondayOffset = (first.getDay() + 6) % 7;
    const start = new Date(first);
    start.setDate(first.getDate() - mondayOffset);
    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(start);
      date.setDate(start.getDate() + index);
      return {
        date,
        key: localDate(date),
        inMonth: date.getMonth() === visibleMonth.getMonth(),
      };
    });
  }, [visibleMonth]);

  const dayEndCounts = useMemo(() => {
    const counts = {};
    numberedDayEnds.forEach((dayEnd) => {
      const key = dayEnd.day_date;
      if (branchFilter === 'all' || (dayEnd.branch_type || 'main') === branchFilter) {
        counts[key] = (counts[key] || 0) + 1;
      }
    });
    return counts;
  }, [numberedDayEnds, branchFilter]);

  const findDayEnd = (date, branch) => numberedDayEnds
    .filter((dayEnd) =>
      dayEnd.day_date === date
      && (branch === 'all' || (dayEnd.branch_type || 'main') === branch)
    )
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))[0];

  const changeMonth = (amount) => {
    setVisibleMonth((current) => new Date(current.getFullYear(), current.getMonth() + amount, 1));
  };

  const selectCalendarDate = (date) => {
    setSelectedDate(date);
    const nextDayEnd = findDayEnd(date, branchFilter);
    const nextId = nextDayEnd?.id || null;
    setIsDetailOpen(!!nextId);
    if (nextId !== selectedId) {
      detailRequest.current += 1;
      setSelectedId(nextId);
      setDetail(null);
      setVerifyData(null);
      setDetailLoading(false);
    }
    const [year, month] = date.split('-').map(Number);
    setVisibleMonth(new Date(year, month - 1, 1));
  };

  const selectedBranchLabel = branchFilter === 'all'
    ? 'All branches'
    : branches.find((branch) => branch.key === branchFilter)?.label || branchFilter;

  return (
    <div className="admin-root dayend-calendar-page">
      <AdminSidebar />

      <main className="admin-main">
        <header className="admin-header dayend-calendar-header">
          <div>
            <span className="dayend-eyebrow">DAILY OPERATIONS</span>
            <h2>Day End Reports</h2>
            <p>
              {profile?.role === 'franchise_admin'
                  ? 'Select a business date to review your franchise report · 3 PM–3 AM.'
                  : 'Choose a business date and branch to review sales, cash, wastage, and stock · 3 PM–3 AM.'}
            </p>
          </div>
          <label className="dayend-branch-select">
            <span>Branch</span>
            <select
              value={branchFilter}
              onChange={(event) => {
                const nextBranch = event.target.value;
                const nextDayEnd = findDayEnd(selectedDate, nextBranch);
                setBranchFilter(nextBranch);
                const nextId = nextDayEnd?.id || null;
                setIsDetailOpen(!!nextId);
                if (nextId !== selectedId) {
                  detailRequest.current += 1;
                  setSelectedId(nextId);
                  setDetail(null);
                  setVerifyData(null);
                  setDetailLoading(false);
                }
              }}
              disabled={profile?.role === 'franchise_admin'}
            >
              {profile?.role !== 'franchise_admin' && <option value="all">All branches</option>}
              {branches.map((branch) => (
                <option key={branch.key} value={branch.key}>{branch.label}</option>
              ))}
            </select>
          </label>
        </header>

        <section className="admin-content dayend-calendar-content">
          {loadError && <div className="dayend-page-error" role="alert">{loadError}</div>}
          <div className="dayend-calendar-layout">
            <section className="dayend-calendar-card">
              <div className="dayend-calendar-heading">
                <div>
                  <span className="dayend-eyebrow">REPORT CALENDAR</span>
                  <h3>{visibleMonth.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h3>
                  <p>{selectedBranchLabel} · select a day to view its report</p>
                </div>
                <div className="dayend-month-controls">
                  <button type="button" onClick={() => changeMonth(-1)} aria-label="Previous month">‹</button>
                  <button type="button" onClick={() => {
                    const businessToday = getCurrentBusinessDate();
                    setVisibleMonth(monthStartFromDateInput(businessToday));
                    selectCalendarDate(businessToday);
                  }}>Business day</button>
                  <button type="button" onClick={() => changeMonth(1)} aria-label="Next month">›</button>
                </div>
              </div>

              <div className="dayend-calendar-grid" role="grid" aria-label="Day End report calendar">
                {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => (
                  <div className="dayend-weekday" role="columnheader" key={day}>{day}</div>
                ))}
                {calendarDays.map(({ date, key, inMonth }) => {
                  const count = dayEndCounts[key] || 0;
                  const isSelected = selectedDate === key;
                  const isToday = currentBusinessDate === key;
                  return (
                    <button
                      type="button"
                      role="gridcell"
                      key={key}
                      className={[
                        'dayend-calendar-day',
                        inMonth ? '' : 'outside-month',
                        isSelected ? 'selected' : '',
                        isToday ? 'today' : '',
                        count ? 'has-report' : '',
                      ].filter(Boolean).join(' ')}
                      onClick={() => selectCalendarDate(key)}
                      aria-label={`${date.toLocaleDateString()}${count ? `, ${count} day-end report${count > 1 ? 's' : ''}` : ', no day-end report'}`}
                      aria-pressed={isSelected}
                    >
                      <span>{date.getDate()}</span>
                      {count > 0 && <i aria-hidden="true">{count > 1 ? count : ''}</i>}
                    </button>
                  );
                })}
              </div>

              <div className="dayend-calendar-legend">
                <span><i className="legend-report" /> Report submitted</span>
                <span><i className="legend-today" /> Current business day</span>
              </div>
            </section>

            <section className="dayend-date-results">
              <div className="dayend-results-heading">
                <div>
                  <span className="dayend-eyebrow">SELECTED BUSINESS DAY</span>
                  <h3>{new Date(`${selectedDate}T00:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</h3>
                </div>
                <span className="dayend-result-count">
                  {matchingDayEnds.length} {matchingDayEnds.length === 1 ? 'report' : 'reports'}
                </span>
              </div>
              {loading ? (
                <div className="dayend-results-empty"><span className="dayend-loading-dot" /> Loading reports…</div>
              ) : matchingDayEnds.length === 0 ? (
                <div className="dayend-results-empty">
                  <span className="dayend-empty-symbol" aria-hidden="true">⌑</span>
                  <strong>No Day End report for this date</strong>
                  <span>Choose a highlighted calendar date to review a submitted report.</span>
                </div>
              ) : (
                <div className="dayend-date-report-list">
                  {matchingDayEnds.map((dayEnd) => {
                    const active = selectedId === dayEnd.id;
                    return (
                      <button
                        type="button"
                        key={dayEnd.id}
                        className={`dayend-date-report ${active ? 'active' : ''}`}
                        onClick={() => handleSelect(dayEnd.id)}
                      >
                        <span className="dayend-report-icon" aria-hidden="true">↗</span>
                        <span className="dayend-report-copy">
                          <strong>Day {dayEnd.day_number} report</strong>
                          <small>{dayEnd.branch_type || 'main'} · {new Date(dayEnd.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</small>
                        </span>
                        <span className="dayend-report-total">Rs. {Number(dayEnd.total_sales || 0).toFixed(2)}</span>
                        <span className="dayend-report-arrow" aria-hidden="true">›</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          </div>

        </section>
      </main>
        {isDetailOpen && (
            <div
              className="dayend-modal-backdrop"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) setIsDetailOpen(false);
              }}
            >
              <section
                className="dayend-report-modal"
                role="dialog"
                aria-modal="true"
                aria-labelledby="dayend-modal-title"
              >
                <header className="dayend-modal-header">
                  <div>
                    <span className="dayend-eyebrow">DAILY REPORT</span>
                    <h2 id="dayend-modal-title">Day End details</h2>
                    <p>{selectedBranchLabel} · {selectedDate}</p>
                  </div>
                  <button
                    type="button"
                    className="dayend-modal-close"
                    aria-label="Close Day End report"
                    onClick={() => setIsDetailOpen(false)}
                  >
                    ×
                  </button>
                </header>
                {loadError && <div className="dayend-page-error" role="alert">{loadError}</div>}
                <div className="dayend-modal-content">
          <div className="dayend-detail">
                {selectedId && detailLoading ? (
                  <div className="dayend-empty glass-light">
                    <span className="dayend-empty-icon">⏳</span>
                    <h3>Loading details…</h3>
                  </div>
                ) : detail ? (
                  <>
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

                    <div className="stat-grid">
                      <div className="stat-card glass-light">
                        <span className="stat-icon">💰</span>
                        <span className="stat-label">Total Sales</span>
                        <span className="stat-value orange">
                          Rs. {Number(detail.total_sales).toFixed(2)}
                        </span>
                      </div>
                      <div className="stat-card glass-light">
                        <span className="stat-icon">💵</span>
                        <span className="stat-label">
                          {(detail.manual_snapshot || []).some((item) => Object.prototype.hasOwnProperty.call(item, 'expected_qty'))
                            ? 'Cash sales less petty cash (excludes opening cash)'
                            : 'Cash in Drawer'}
                        </span>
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
                        <span className="stat-label">Wastage total (mixed units)</span>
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
                              <span className="list-qty">− {w.qty} {w.unit || ''}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="panel glass-light">
                      <div className="panel-header">
                        <h4>📊 Remaining Stock Verification</h4>
                        <span className="panel-hint">
                          Counts are compared with stock captured at submission. Older entries use current stock.
                        </span>
                      </div>

                      {verifyData && verifyData.comparison.length > 0 ? (
                        <table className="verify-table">
                          <thead>
                            <tr>
                              <th>Item</th>
                              <th>Cashier Reported</th>
                              <th>System Stock</th>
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
                                  {c.item_name} {c.unit}
                                  {c.matched_name &&
                                    c.matched_name !== c.item_name && (
                                      <span className="verify-matched">
                                        {' '}
                                        → {c.matched_name}
                                      </span>
                                    )}
                                </td>
                                <td>{c.cashier_qty === null ? 'Not counted' : c.cashier_qty}</td>
                                <td>
                                  {c.actual_qty === null ? '—' : c.actual_qty}{!c.captured && c.actual_qty !== null ? ' (current)' : ''}
                                </td>
                                <td>
                                  {c.diff === null ? (
                                    <span className="verify-note">
                                      {c.conflict ? 'Recipe conflict' : c.cashier_qty === null ? 'Not counted' : 'Not linked to a product'}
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
              </section>
            </div>
          )}
    </div>
  );
}