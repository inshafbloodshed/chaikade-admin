import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { supabase } from '../lib/supabase';
import AdminSidebar from '../components/AdminSidebar';
import { getProfile } from '../lib/auth';
import { fetchAllRows } from '../lib/fetchAllRows';
import { startDashboardLiveRefresh } from '../lib/dashboardLiveRefresh';
import {
  addCalendarDays,
  getBusinessDate,
  getBusinessDayTimestampRange,
  getCurrentBusinessDate,
} from '../lib/businessDay';
import './PettyCash.css';

const REFRESH_OPTIONS = {
  tables: ['petty_cash_expenses', 'petty_cash_reimbursements'],
  events: ['INSERT', 'UPDATE', 'DELETE'],
};

export default function PettyCashAdmin() {
  const today = getCurrentBusinessDate();
  const [fromDate, setFromDate] = useState(() => addCalendarDays(today, -30));
  const [toDate, setToDate] = useState(today);
  const [selectedBranch, setSelectedBranch] = useState('all');
  const [profile, setProfile] = useState(null);
  const [branches, setBranches] = useState([]);
  const [expenses, setExpenses] = useState([]);
  const [reimbursements, setReimbursements] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const requestRef = useRef(0);

  const loadData = useCallback(async (showLoader = true) => {
    if (showLoader) setLoading(true);
    const requestId = ++requestRef.current;
    try {
      if (!fromDate || !toDate || fromDate > toDate) {
        throw new Error('Choose a valid business-date range.');
      }
      const currentProfile = await getProfile(true);
      if (!currentProfile?.active || !['admin', 'franchise_admin'].includes(currentProfile.role)) {
        throw new Error('An admin or franchise admin account is required.');
      }
      const isFranchise = currentProfile.role === 'franchise_admin';
      const branch = isFranchise ? currentProfile.branch : 'all';
      if (isFranchise && (!branch || branch === 'all')) {
        throw new Error('No valid branch is assigned to this account.');
      }
      const { startIso, endExclusiveIso } = getBusinessDayTimestampRange(fromDate, toDate);
      const queryHistory = (table) => {
        let query = supabase.from(table).select('*')
          .gte('created_at', startIso)
          .lt('created_at', endExclusiveIso)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false });
        if (table === 'petty_cash_expenses') query = query.eq('expense_type', 'petty_cash');
        if (branch !== 'all') query = query.eq('branch_type', branch);
        return query;
      };
      let branchQuery = supabase.from('franchise_branches')
        .select('branch_key, display_name')
        .order('display_name');
      if (isFranchise) branchQuery = branchQuery.eq('branch_key', branch);
      const [expenseRows, reimbursementRows, branchResult] = await Promise.all([
        fetchAllRows(() => queryHistory('petty_cash_expenses')),
        fetchAllRows(() => queryHistory('petty_cash_reimbursements')),
        branchQuery,
      ]);
      if (branchResult.error) throw branchResult.error;
      if (requestId !== requestRef.current) return;

      const branchNames = new Map(isFranchise ? [[branch, branch]] : [['main', 'Main Branch']]);
      (branchResult.data || []).forEach((item) => {
        branchNames.set(item.branch_key, item.display_name || item.branch_key);
      });
      [...expenseRows, ...reimbursementRows].forEach((item) => {
        const key = item.branch_type || 'main';
        if (!branchNames.has(key)) branchNames.set(key, key);
      });
      setProfile(currentProfile);
      setBranches(Array.from(branchNames, ([key, label]) => ({ key, label })));
      setExpenses(expenseRows);
      setReimbursements(reimbursementRows);
      setLoadError('');
    } catch (error) {
      if (requestId === requestRef.current) setLoadError(`Unable to load petty-cash history: ${error.message}`);
    } finally {
      if (requestId === requestRef.current) setLoading(false);
    }
  }, [fromDate, toDate]);

  useEffect(() => {
    setLoading(true);
    const stop = startDashboardLiveRefresh(supabase, () => loadData(false), REFRESH_OPTIONS);
    return () => {
      stop();
      requestRef.current += 1;
    };
  }, [loadData]);

  const filteredExpenses = useMemo(() => selectedBranch === 'all'
    ? expenses
    : expenses.filter((item) => (item.branch_type || 'main') === selectedBranch),
  [expenses, selectedBranch]);
  const filteredReimbursements = useMemo(() => selectedBranch === 'all'
    ? reimbursements
    : reimbursements.filter((item) => (item.branch_type || 'main') === selectedBranch),
  [reimbursements, selectedBranch]);
  const totalExpenses = filteredExpenses.reduce((sum, item) => sum + Number(item.amount || 0), 0);
  const isFranchiseAdmin = profile?.role === 'franchise_admin';
  const branchLabel = (key) => branches.find((branch) => branch.key === (key || 'main'))?.label || key || 'Main Branch';

  return (
    <div className="admin-root petty-cash-page">
      <AdminSidebar />
      <main className="admin-main">
        <header className="admin-header">
          <div>
            <h2>Petty Cash Expenses</h2>
            <p>Expenses are deducted from sales; no separate top-up is required.</p>
          </div>
          <button type="button" className="admin-refresh-btn" onClick={() => loadData()}>
            Refresh
          </button>
        </header>

        <section className="admin-content petty-cash-content">
          <div className="filter-bar petty-cash-filters">
            <div className="filter-group">
              <label htmlFor="petty-from">From</label>
              <input id="petty-from" type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} />
            </div>
            <div className="filter-group">
              <label htmlFor="petty-to">To</label>
              <input id="petty-to" type="date" value={toDate} onChange={(event) => setToDate(event.target.value)} />
            </div>
            {!isFranchiseAdmin && (
              <div className="filter-group">
                <label htmlFor="petty-branch">Branch</label>
                <select id="petty-branch" value={selectedBranch} onChange={(event) => setSelectedBranch(event.target.value)}>
                  <option value="all">All Branches</option>
                  {branches.map((branch) => <option key={branch.key} value={branch.key}>{branch.label}</option>)}
                </select>
              </div>
            )}
          </div>
          {loadError && <p className="error" role="alert">{loadError}</p>}
          {loading ? <div className="empty-small">Loading…</div> : !loadError && (
            <>
              <div className="petty-cash-summary glass-light">
                <div>
                  <span>Expenses in selected period</span>
                  <strong>Rs. {totalExpenses.toFixed(2)}</strong>
                </div>
                <div>
                  <span>Recorded items</span>
                  <strong>{filteredExpenses.length}</strong>
                </div>
              </div>
              <p className="petty-cash-note">
                Petty-cash expenses are included once in the report&apos;s operating expenses.
                Recording an expense is allowed even if estimated available cash becomes negative.
              </p>
              <div className="panel glass-light petty-cash-history">
                <div className="panel-header"><h4>Expense History</h4></div>
                {filteredExpenses.length === 0 ? <div className="empty-small">No expenses in this range</div> : (
                  <div className="list">
                    {filteredExpenses.map((item) => (
                      <div key={item.id} className="petty-cash-history-row">
                        <div><strong>{item.description}</strong><span>{branchLabel(item.branch_type)} · {getBusinessDate(item.created_at)}</span></div>
                        <strong>− Rs. {Number(item.amount).toFixed(2)}</strong>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="panel glass-light petty-cash-history">
                <div className="panel-header"><h4>Past Reimbursements</h4></div>
                <p className="panel-hint">Previous top-ups remain here for reference; new top-ups are not used.</p>
                {filteredReimbursements.length === 0 ? <div className="empty-small">No past reimbursements in this range</div> : (
                  <div className="list">
                    {filteredReimbursements.map((item) => (
                      <div key={item.id} className="petty-cash-history-row">
                        <div><strong>{item.note || 'Reimbursement'}</strong><span>{branchLabel(item.branch_type)} · {getBusinessDate(item.created_at)}</span></div>
                        <strong>+ Rs. {Number(item.amount).toFixed(2)}</strong>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </main>
    </div>
  );
}
