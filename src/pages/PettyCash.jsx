import { useState, useEffect, useCallback, useMemo } from 'react';
import { supabase } from '../lib/supabase';
import AdminSidebar from '../components/AdminSidebar';
import { getProfile } from '../lib/auth';
import {
  addCalendarDays,
  getBusinessDate,
  getBusinessDayTimestampRange,
  getCurrentBusinessDate,
  isWithinBusinessDayRange,
} from '../lib/businessDay';
import './PettyCash.css';

export default function PettyCashAdmin() {
  const today = getCurrentBusinessDate();
  const thirtyDaysAgo = addCalendarDays(today, -30);
  const [fromDate, setFromDate] = useState(thirtyDaysAgo);
  const [toDate, setToDate] = useState(today);

  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState(null);
  const [branches, setBranches] = useState([]);              // [{key,label}]
  const [selectedBranch, setSelectedBranch] = useState('all');

  const [cashBalances, setCashBalances] = useState({});       // { branch: balance }
  const [expenses, setExpenses] = useState([]);               // all expenses
  const [reimbursements, setReimbursements] = useState([]);   // all reimbursements

  // Reimburse form state
  const [showReimburse, setShowReimburse] = useState(false);
  const [reimburseBranch, setReimburseBranch] = useState('main');
  const [reimburseAmount, setReimburseAmount] = useState('');
  const [reimburseNote, setReimburseNote] = useState('');
  const [reimburseSaving, setReimburseSaving] = useState(false);
  const [reimburseError, setReimburseError] = useState('');

  // -------- Load --------
  const loadData = useCallback(async () => {
    setLoading(true);
    const currentProfile = await getProfile(true);
    const isFranchiseAdmin = currentProfile?.role === 'franchise_admin';
    setProfile(currentProfile);
    const { startIso: fromIso, endExclusiveIso: toIso } =
      getBusinessDayTimestampRange(fromDate, toDate);

    let cashiersQuery = supabase.from('cashiers').select('branch_type, location, name');
    let cashQuery = supabase.from('petty_cash').select('branch_type, balance');
    let expensesQuery = supabase
      .from('petty_cash_expenses')
      .select('*')
      .eq('expense_type', 'petty_cash')
      .gte('created_at', fromIso)
      .lt('created_at', toIso)
      .order('created_at', { ascending: false });
    let reimbursementsQuery = supabase
      .from('petty_cash_reimbursements')
      .select('*')
      .gte('created_at', fromIso)
      .lt('created_at', toIso)
      .order('created_at', { ascending: false });
    if (isFranchiseAdmin) {
      cashiersQuery = cashiersQuery.eq('branch_type', currentProfile.branch);
      cashQuery = cashQuery.eq('branch_type', currentProfile.branch);
      expensesQuery = expensesQuery.eq('branch_type', currentProfile.branch);
      reimbursementsQuery = reimbursementsQuery.eq(
        'branch_type',
        currentProfile.branch
      );
    }

    const [
      { data: cashiers },
      { data: cashRows },
      { data: exps },
      { data: reimburs },
    ] = await Promise.all([
      cashiersQuery,
      cashQuery,
      expensesQuery,
      reimbursementsQuery,
    ]);

    // Build branches from cashiers + petty_cash rows
    const map = isFranchiseAdmin
      ? new Map([[currentProfile.branch, currentProfile.location || currentProfile.branch]])
      : new Map([['main', 'Main Branch']]);
    (cashiers || []).forEach((c) => {
      const k = c.branch_type || 'main';
      if (k === 'main') return;
      if (!map.has(k)) map.set(k, `Franchise · ${c.location || c.name || k}`);
    });
    (cashRows || []).forEach((c) => {
      if (c.branch_type && !map.has(c.branch_type)) {
        map.set(c.branch_type, c.branch_type === 'main' ? 'Main Branch' : `Franchise · ${c.branch_type}`);
      }
    });
    const businessExpenses = (exps || []).filter((expense) =>
      isWithinBusinessDayRange(expense.created_at, fromDate, toDate)
    );
    const businessReimbursements = (reimburs || []).filter((reimbursement) =>
      isWithinBusinessDayRange(reimbursement.created_at, fromDate, toDate)
    );

    const branchList = Array.from(map.entries()).map(([key, label]) => ({ key, label }));
    setBranches(branchList);
    setReimburseBranch((prev) =>
      isFranchiseAdmin
        ? currentProfile.branch
        : branchList.find((b) => b.key === prev)
        ? prev
        : branchList[0]?.key || 'main'
    );

    // Balances map
    const bmap = {};
    (cashRows || []).forEach((c) => { bmap[c.branch_type] = Number(c.balance || 0); });
    // ensure branches with no row show 0
    branchList.forEach((b) => {
      if (bmap[b.key] === undefined) bmap[b.key] = 0;
    });
    setCashBalances(bmap);

    setExpenses(businessExpenses);
    setReimbursements(businessReimbursements);
    setLoading(false);
  }, [fromDate, toDate]);

  useEffect(() => { loadData(); }, [loadData]);

  // -------- Derived summary --------
  const stats = useMemo(() => {
    const totalBalance = Object.values(cashBalances).reduce((s, v) => s + Number(v || 0), 0);
    const totalExpenses = expenses.reduce((s, e) => s + Number(e.amount || 0), 0);
    const totalReimbursed = reimbursements.reduce((s, r) => s + Number(r.amount || 0), 0);
    return { totalBalance, totalExpenses, totalReimbursed };
  }, [cashBalances, expenses, reimbursements]);

  // Filtered rows for display
  const filteredExpenses = useMemo(() => {
    if (selectedBranch === 'all') return expenses;
    return expenses.filter((e) => (e.branch_type || 'main') === selectedBranch);
  }, [expenses, selectedBranch]);

  const filteredReimbursements = useMemo(() => {
    if (selectedBranch === 'all') return reimbursements;
    return reimbursements.filter((r) => (r.branch_type || 'main') === selectedBranch);
  }, [reimbursements, selectedBranch]);
  const isFranchiseAdmin = profile?.role === 'franchise_admin';
  const reimburseBranchLabel = branches.find((branch) => branch.key === reimburseBranch)?.label
    || reimburseBranch;
  const currentReimburseBalance = Number(cashBalances[reimburseBranch] || 0);
  const reimburseAmountValue = Number(reimburseAmount);
  const projectedReimburseBalance = currentReimburseBalance
    + (Number.isFinite(reimburseAmountValue) && reimburseAmountValue > 0 ? reimburseAmountValue : 0);

  // -------- Reimburse --------
  const openReimburse = (branchKey) => {
    setReimburseBranch(
      isFranchiseAdmin
        ? profile.branch
        : branchKey || (selectedBranch === 'all' ? 'main' : selectedBranch)
    );
    setReimburseAmount('');
    setReimburseNote('');
    setReimburseError('');
    setShowReimburse(true);
  };

  const handleReimburse = async (e) => {
    e.preventDefault();
    setReimburseError('');

    const amt = Number(reimburseAmount);
    if (!amt || amt <= 0) return setReimburseError('Enter a valid amount');

    setReimburseSaving(true);
    try {
      // Update balance
      const current = Number(cashBalances[reimburseBranch] || 0);
      const newBal = current + amt;

      // upsert petty_cash row
      const { data: existing, error: existingError } = await supabase
        .from('petty_cash')
        .select('id')
        .eq('branch_type', reimburseBranch)
        .maybeSingle();
      if (existingError) throw existingError;

      if (existing) {
        const { error: updateError } = await supabase
          .from('petty_cash')
          .update({ balance: newBal, updated_at: new Date().toISOString() })
          .eq('branch_type', reimburseBranch);
        if (updateError) throw updateError;
      } else {
        const { error: insertError } = await supabase.from('petty_cash').insert({
          branch_type: reimburseBranch,
          balance: newBal,
        });
        if (insertError) throw insertError;
      }

      // Log reimbursement
      const { error: reimbursementError } = await supabase
        .from('petty_cash_reimbursements')
        .insert({
          branch_type: reimburseBranch,
          amount: amt,
          note: reimburseNote.trim(),
        });
      if (reimbursementError) throw reimbursementError;

      setShowReimburse(false);
      await loadData();
    } catch (err) {
      setReimburseError('Reimbursement failed: ' + err.message);
    } finally {
      setReimburseSaving(false);
    }
  };

  // -------- Render --------
  return (
    <div className="admin-root petty-cash-page">
      <AdminSidebar />

      <main className="admin-main">
        <header className="admin-header">
          <div>
            <h2>Petty Cash</h2>
            <p>Balance per branch, expenses, and reimbursements · business date starts at 3 PM</p>
          </div>
          <button type="button" className="admin-refresh-btn" onClick={() => openReimburse(selectedBranch !== 'all' ? selectedBranch : 'main')}>
            💵 Reimburse
          </button>
        </header>

        {/* Filters */}
        {!isFranchiseAdmin && (
          <div className="filter-bar">
            <div className="filter-group">
              <label>From</label>
              <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
            </div>
            <div className="filter-group">
              <label>To</label>
              <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
            </div>
            <div className="filter-group">
              <label>Branch</label>
              <select value={selectedBranch} onChange={(e) => setSelectedBranch(e.target.value)}>
                <option value="all">All Branches</option>
                {branches.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}
              </select>
            </div>
            <button className="filter-reset" onClick={() => {
              setFromDate(thirtyDaysAgo);
              setToDate(today);
              setSelectedBranch('all');
            }}>Reset</button>
          </div>
        )}

        <section className="admin-content">
          {loading ? (
            <div className="empty-small">Loading…</div>
          ) : (
            <>
              {/* Summary */}
              <div className="stat-grid" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
                <div className="stat-card glass-light">
                  <span className="stat-icon">💰</span>
                  <span className="stat-label">Total Available</span>
                  <span className="stat-value orange">Rs. {stats.totalBalance.toFixed(2)}</span>
                </div>
                <div className="stat-card glass-light">
                  <span className="stat-icon">📉</span>
                  <span className="stat-label">Expenses ({fromDate} → {toDate})</span>
                  <span className="stat-value red">Rs. {stats.totalExpenses.toFixed(2)}</span>
                </div>
                <div className="stat-card glass-light">
                  <span className="stat-icon">📈</span>
                  <span className="stat-label">Reimbursed</span>
                  <span className="stat-value green">Rs. {stats.totalReimbursed.toFixed(2)}</span>
                </div>
              </div>

              {/* Branch balances */}
              <div className="section-title"><h3>{isFranchiseAdmin ? 'Your Franchise Petty Cash' : 'Petty Cash by Branch'}</h3></div>
              <div className="pc-branch-grid">
                {branches.map((b) => {
                  const bal = Number(cashBalances[b.key] || 0);
                  const branchExp = expenses.filter((e) => (e.branch_type || 'main') === b.key).reduce((s, e) => s + Number(e.amount || 0), 0);
                  const branchReimb = reimbursements.filter((r) => (r.branch_type || 'main') === b.key).reduce((s, r) => s + Number(r.amount || 0), 0);
                  const active = selectedBranch === b.key;

                  return (
                    <div
                      key={b.key}
                      className={`pc-branch-card glass-light ${active ? 'pc-selected' : ''}`}
                      onClick={() => setSelectedBranch(b.key)}
                    >
                      <div className="pc-branch-header">
                        <h4>{b.label}</h4>
                        <button
                          className="pc-reimburse-btn"
                          onClick={(e) => { e.stopPropagation(); openReimburse(b.key); }}
                        >
                          💵 Reimburse
                        </button>
                      </div>
                      <div className="pc-balance">Rs. {bal.toFixed(2)}</div>
                      <div className="pc-row"><span>Spent</span><strong>Rs. {branchExp.toFixed(0)}</strong></div>
                      <div className="pc-row"><span>Reimbursed</span><strong className="green">Rs. {branchReimb.toFixed(0)}</strong></div>
                    </div>
                  );
                })}
              </div>

              {/* Two columns: expenses + reimbursements */}
              <div className="two-col">
                <div className="panel glass-light">
                  <div className="panel-header">
                    <h4>📉 Expense History</h4>
                  </div>
                  {filteredExpenses.length === 0 ? (
                    <div className="empty-small">No expenses in this range</div>
                  ) : (
                    <div className="list">
                      {filteredExpenses.slice(0, 30).map((ex) => (
                        <div key={ex.id} className="list-row">
                          <span className="list-name">{ex.description}</span>
                          <span className="list-branch">{ex.branch_type || 'main'}</span>
                          <span className="list-qty">{getBusinessDate(ex.created_at)}</span>
                          <span className="list-revenue" style={{ color: '#dc2626' }}>
                            − Rs. {Number(ex.amount).toFixed(2)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="panel glass-light">
                  <div className="panel-header">
                    <h4>📈 Reimbursement History</h4>
                  </div>
                  {filteredReimbursements.length === 0 ? (
                    <div className="empty-small">No reimbursements in this range</div>
                  ) : (
                    <div className="list">
                      {filteredReimbursements.slice(0, 30).map((r) => (
                        <div key={r.id} className="list-row">
                          <span className="list-name">{r.note || 'Reimbursement'}</span>
                          <span className="list-branch">{r.branch_type || 'main'}</span>
                          <span className="list-qty">{getBusinessDate(r.created_at)}</span>
                          <span className="list-revenue" style={{ color: '#16a34a' }}>
                            + Rs. {Number(r.amount).toFixed(2)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </section>
      </main>

      {/* Reimburse Modal */}
      {showReimburse && (
        <div
          className="pc-reimburse-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !reimburseSaving) {
              setShowReimburse(false);
            }
          }}
        >
          <section
            className="pc-reimburse-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="pc-reimburse-title"
          >
            <header className="pc-reimburse-heading">
              <span className="pc-reimburse-heading-icon" aria-hidden="true">↗</span>
              <div>
                <span className="pc-reimburse-eyebrow">PETTY CASH TOP-UP</span>
                <h3 id="pc-reimburse-title">Reimburse petty cash</h3>
                <p>Add funds to a branch balance.</p>
              </div>
              <button
                type="button"
                className="pc-reimburse-close"
                aria-label="Close reimbursement form"
                onClick={() => setShowReimburse(false)}
                disabled={reimburseSaving}
              >
                ×
              </button>
            </header>

            <form onSubmit={handleReimburse} className="pc-reimburse-form">
              <label className="pc-reimburse-field">
                <span>Branch</span>
                {isFranchiseAdmin ? (
                  <span className="pc-reimburse-branch">{reimburseBranchLabel}</span>
                ) : (
                  <select value={reimburseBranch} onChange={(event) => setReimburseBranch(event.target.value)}>
                    {branches.map((branch) => (
                      <option key={branch.key} value={branch.key}>{branch.label}</option>
                    ))}
                  </select>
                )}
              </label>

              <div className="pc-reimburse-balance">
                <div>
                  <span>Current balance</span>
                  <strong>Rs. {currentReimburseBalance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
                </div>
                <span className="pc-reimburse-arrow" aria-hidden="true">→</span>
                <div>
                  <span>After top-up</span>
                  <strong className="pc-reimburse-projected">
                    Rs. {projectedReimburseBalance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </strong>
                </div>
              </div>

              <label className="pc-reimburse-field">
                <span>Amount to add</span>
                <span className="pc-reimburse-amount">
                  <span>Rs.</span>
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={reimburseAmount}
                    onChange={(event) => setReimburseAmount(event.target.value)}
                    autoFocus
                    placeholder="0.00"
                    required
                  />
                </span>
              </label>

              <label className="pc-reimburse-field">
                <span>Note <small>Optional</small></span>
                <input
                  value={reimburseNote}
                  onChange={(event) => setReimburseNote(event.target.value)}
                  placeholder="e.g. Weekly cash top-up"
                />
              </label>

              {reimburseError && <p className="pc-reimburse-error" role="alert">{reimburseError}</p>}

              <div className="pc-reimburse-actions">
                <button
                  type="button"
                  className="pc-reimburse-cancel"
                  onClick={() => setShowReimburse(false)}
                  disabled={reimburseSaving}
                >
                  Cancel
                </button>
                <button type="submit" className="pc-reimburse-submit" disabled={reimburseSaving}>
                  {reimburseSaving ? 'Saving…' : 'Add funds'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}