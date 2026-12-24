import { useCallback, useEffect, useMemo, useState } from 'react';
import AdminSidebar from '../components/AdminSidebar';
import { getProfile } from '../lib/auth';
import { getCurrentBusinessDate } from '../lib/businessDay';
import { fetchAllRows } from '../lib/fetchAllRows';
import { supabase } from '../lib/supabase';
import './Expenses.css';

const firstOfMonth = () => `${getCurrentBusinessDate().slice(0, 7)}-01`;
const emptyExpense = () => ({ description: '', amount: '' });

function currency(value) {
  return `Rs. ${Number(value || 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatDate(value) {
  if (!value) return 'Select a date';
  return new Date(`${value}T00:00:00`).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export default function Expenses() {
  const [profile, setProfile] = useState(null);
  const [branches, setBranches] = useState([{ key: 'main', label: 'Main Branch' }]);
  const [branchKey, setBranchKey] = useState('main');
  const [expenses, setExpenses] = useState([]);
  const [selectedDate, setSelectedDate] = useState(getCurrentBusinessDate);
  const [historyFrom, setHistoryFrom] = useState(firstOfMonth);
  const [historyTo, setHistoryTo] = useState(getCurrentBusinessDate);
  const [expenseForm, setExpenseForm] = useState(emptyExpense);
  const [expenseSaving, setExpenseSaving] = useState(false);
  const [selectedHistory, setSelectedHistory] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');

  const isFranchiseAdmin = profile?.role === 'franchise_admin';

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      if (!historyFrom || !historyTo || historyFrom > historyTo) {
        throw new Error('Choose a valid history date range.');
      }

      const currentProfile = await getProfile(true);
      if (!currentProfile || !['admin', 'franchise_admin'].includes(currentProfile.role)) {
        throw new Error('An admin or franchise admin account is required.');
      }
      setProfile(currentProfile);

      const scopedBranch = currentProfile.role === 'franchise_admin'
        ? currentProfile.branch
        : branchKey;
      let branchQuery = supabase
        .from('franchise_branches')
        .select('branch_key, display_name, active')
        .order('display_name');
      if (currentProfile.role === 'franchise_admin') {
        branchQuery = branchQuery.eq('branch_key', scopedBranch);
      }

      const createExpenseQuery = () => {
        let query = supabase
          .from('other_expenses')
          .select('id, branch_type, expense_date, description, amount, created_at')
          .gte('expense_date', historyFrom)
          .lte('expense_date', historyTo)
          .order('expense_date', { ascending: false })
          .order('created_at', { ascending: false })
          .order('id', { ascending: false });
        if (scopedBranch !== 'all') {
          query = query.eq('branch_type', scopedBranch);
        }
        return query;
      };

      const [{ data: branchRows, error: branchError }, expenseRows] = await Promise.all([
        branchQuery,
        fetchAllRows(createExpenseQuery),
      ]);
      if (branchError) throw branchError;

      const branchOptions = [
        { key: 'main', label: 'Main Branch' },
        ...(branchRows || []).map((branch) => ({
          key: branch.branch_key,
          label: branch.display_name || branch.branch_key,
        })),
      ].filter((branch, index, list) => list.findIndex((item) => item.key === branch.key) === index);
      setBranches(branchOptions);
      setExpenses(expenseRows);
      if (currentProfile.role === 'franchise_admin') {
        setBranchKey(currentProfile.branch);
      } else if (scopedBranch !== 'all' && !branchOptions.some((branch) => branch.key === scopedBranch)) {
        setBranchKey('main');
      }
    } catch (loadError) {
      setLoadError(loadError.message || 'Unable to load expenses.');
    } finally {
      setLoading(false);
    }
  }, [branchKey, historyFrom, historyTo]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const total = useMemo(
    () => expenses.reduce((sum, expense) => sum + Number(expense.amount || 0), 0),
    [expenses]
  );

  const saveExpense = async (event) => {
    event.preventDefault();
    setError('');
    setNotice('');
    const description = expenseForm.description.trim();
    const amount = Number(expenseForm.amount);
    if (!description) return setError('Enter an expense description.');
    if (!Number.isFinite(amount) || amount <= 0) return setError('Enter an amount greater than zero.');
    if (!selectedDate) return setError('Select an expense date.');
    if (!profile || branchKey === 'all') return setError('Select a branch before recording an expense.');

    setExpenseSaving(true);
    try {
      const { error: saveError } = await supabase.from('other_expenses').insert({
        branch_type: isFranchiseAdmin ? profile.branch : branchKey,
        expense_date: selectedDate,
        description,
        amount,
        created_by: profile.user.id,
      });
      if (saveError) throw saveError;
      setExpenseForm(emptyExpense());
      setNotice('Expense recorded.');
      await loadData();
    } catch (saveError) {
      setError(saveError.message || 'Unable to record this expense.');
    } finally {
      setExpenseSaving(false);
    }
  };

  const branchLabel = (key) => branches.find((branch) => branch.key === key)?.label || key;
  const canAddExpense = profile && branchKey !== 'all' && !loading && !loadError;

  return (
    <div className="admin-root expenses-page">
      <AdminSidebar />
      <main className="admin-main">
        <header className="admin-header expenses-header">
          <div>
            <span className="expenses-eyebrow">DAILY COST MANAGEMENT</span>
            <h2>Expenses</h2>
            <p>Record expenses and review their history. Business dates follow the 3 PM–3 AM shop day.</p>
          </div>
          <div className="expenses-header-controls">
            {!isFranchiseAdmin && (
              <label className="expenses-control">
                <span>Branch</span>
                <select value={branchKey} onChange={(event) => setBranchKey(event.target.value)}>
                  <option value="all">All branches</option>
                  {branches.map((branch) => <option key={branch.key} value={branch.key}>{branch.label}</option>)}
                </select>
              </label>
            )}
            <label className="expenses-control">
              <span>Expense date</span>
              <input type="date" value={selectedDate} onChange={(event) => setSelectedDate(event.target.value)} />
            </label>
          </div>
        </header>

        <section className="admin-content expenses-content">
          {error && <div className="expenses-message error" role="alert">{error}</div>}
          {loadError && <div className="expenses-message error" role="alert">{loadError}</div>}
          {notice && <div className="expenses-message success" role="status">{notice}</div>}

          {!loading && !loadError && <div className="expenses-summary">
            <article className="expenses-summary-card">
              <span className="expenses-summary-icon other" aria-hidden="true">↗</span>
              <div><span>Expenses · date range</span><strong>{currency(total)}</strong></div>
            </article>
          </div>}

          <section className="other-expense-section">
            <div className="expenses-section-heading">
              <div>
                <span className="expenses-eyebrow">OPERATING COSTS</span>
                <h3>Add expense</h3>
                <p>Record an expense for {formatDate(selectedDate)}.</p>
              </div>
            </div>
            {branchKey === 'all' && <p className="expenses-hint">Choose a specific branch to record an expense.</p>}
            <form className="other-expense-form" onSubmit={saveExpense}>
              <label className="expenses-control expense-description-control">
                <span>Description</span>
                <input
                  value={expenseForm.description}
                  onChange={(event) => setExpenseForm((current) => ({ ...current, description: event.target.value }))}
                  placeholder="e.g. Internet, repairs, transport"
                  maxLength={200}
                  required
                />
              </label>
              <label className="expenses-control expense-amount-control">
                <span>Amount (Rs.)</span>
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={expenseForm.amount}
                  onChange={(event) => setExpenseForm((current) => ({ ...current, amount: event.target.value }))}
                  placeholder="0.00"
                  required
                />
              </label>
              <button type="submit" className="expenses-primary-button" disabled={!canAddExpense || expenseSaving}>
                {expenseSaving ? 'Saving…' : 'Add expense'}
              </button>
            </form>
          </section>

          <section className="expense-history-section">
            <div className="expenses-section-heading history-heading">
              <div>
                <span className="expenses-eyebrow">DAILY LEDGER</span>
                <h3>Expense history</h3>
                <p>Click a record to see all its details.</p>
              </div>
              <div className="expense-history-dates">
                <label className="expenses-control">
                  <span>From</span>
                  <input type="date" value={historyFrom} max={historyTo} onChange={(event) => setHistoryFrom(event.target.value)} />
                </label>
                <label className="expenses-control">
                  <span>To</span>
                  <input type="date" value={historyTo} min={historyFrom} onChange={(event) => setHistoryTo(event.target.value)} />
                </label>
              </div>
            </div>
            {loading ? (
              <div className="expenses-empty compact">Loading history…</div>
            ) : loadError ? (
              <div className="expenses-empty compact">Expense history is unavailable.</div>
            ) : expenses.length === 0 ? (
              <div className="expenses-empty compact">No expense records in this date range.</div>
            ) : (
              <div className="expense-history-list">
                {expenses.map((item) => (
                  <button type="button" className="expense-history-row" key={item.id} onClick={() => setSelectedHistory(item)}>
                    <span className="expense-history-icon other" aria-hidden="true">↗</span>
                    <span className="expense-history-copy">
                      <strong>{item.description}</strong>
                      <small>{branchLabel(item.branch_type)} · {formatDate(item.expense_date)}</small>
                    </span>
                    <span className="expense-history-amount">{currency(item.amount)}</span>
                    <span className="expense-history-arrow" aria-hidden="true">›</span>
                  </button>
                ))}
              </div>
            )}
          </section>
        </section>
      </main>

      {selectedHistory && (
        <div className="expenses-modal-backdrop" onClick={() => setSelectedHistory(null)}>
          <div
            className="expenses-modal-card history-detail-modal"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="history-detail-title"
          >
            <div className="expenses-modal-heading">
              <span className="expenses-modal-icon other" aria-hidden="true">↗</span>
              <div>
                <span className="expenses-eyebrow">EXPENSE</span>
                <h3 id="history-detail-title">{selectedHistory.description}</h3>
                <p>{formatDate(selectedHistory.expense_date)}</p>
              </div>
              <button type="button" className="expenses-close-button" onClick={() => setSelectedHistory(null)} aria-label="Close">×</button>
            </div>
            <div className="expense-detail-list">
              <div><span>Description</span><strong>{selectedHistory.description}</strong></div>
              <div><span>Branch</span><strong>{branchLabel(selectedHistory.branch_type)}</strong></div>
              <div><span>Amount</span><strong>{currency(selectedHistory.amount)}</strong></div>
              <div><span>Date</span><strong>{formatDate(selectedHistory.expense_date)}</strong></div>
              <div><span>Recorded at</span><strong>{new Date(selectedHistory.created_at).toLocaleString()}</strong></div>
            </div>
            <div className="expenses-modal-actions">
              <button type="button" className="expenses-primary-button" onClick={() => setSelectedHistory(null)}>Done</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
