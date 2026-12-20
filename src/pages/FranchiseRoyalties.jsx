import { useCallback, useEffect, useMemo, useState } from 'react';
import AdminSidebar from '../components/AdminSidebar';
import { getProfile } from '../lib/auth';
import { supabase } from '../lib/supabase';
import { addCalendarDays, getCurrentBusinessDate } from '../lib/businessDay';
import './FranchiseRoyalties.css';

const DEFAULT_ROYALTY_RATE = 5;

const today = () => getCurrentBusinessDate();

function currentMonthStart() {
  return `${today().slice(0, 7)}-01`;
}

function formatCurrency(value) {
  return `Rs. ${Number(value || 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function dateLabel(value) {
  return new Date(`${value}T00:00:00`).toLocaleDateString();
}

function periodLabel(from, to) {
  return `${dateLabel(from)} – ${dateLabel(to)}`;
}

function periodFor(frequency) {
  const currentDate = today();
  if (frequency === 'daily') {
    return { from: currentDate, to: currentDate };
  }
  const [year, month, day] = currentDate.split('-').map(Number);
  const current = new Date(Date.UTC(year, month - 1, day));
  if (frequency === 'weekly') {
    const start = addCalendarDays(currentDate, -((current.getUTCDay() + 6) % 7));
    return { from: start, to: addCalendarDays(start, 6) };
  }
  const from = `${currentDate.slice(0, 7)}-01`;
  const nextMonth = new Date(Date.UTC(year, month, 1));
  const to = addCalendarDays(
    `${nextMonth.getUTCFullYear()}-${String(nextMonth.getUTCMonth() + 1).padStart(2, '0')}-01`,
    -1
  );
  return {
    from,
    to,
  };
}

export default function FranchiseRoyalties() {
  const [profile, setProfile] = useState(null);
  const [branches, setBranches] = useState([]);
  const [schedules, setSchedules] = useState([]);
  const [dues, setDues] = useState([]);
  const [payments, setPayments] = useState([]);
  const [pendingPayments, setPendingPayments] = useState([]);
  const [branchFilter, setBranchFilter] = useState('all');
  const [fromDate, setFromDate] = useState(currentMonthStart);
  const [toDate, setToDate] = useState(today);
  const [scheduleDrafts, setScheduleDrafts] = useState({});
  const [paymentMethod, setPaymentMethod] = useState('Cash');
  const [paymentReference, setPaymentReference] = useState('');
  const [paymentNotes, setPaymentNotes] = useState('');
  const [loading, setLoading] = useState(true);
  const [savingSchedule, setSavingSchedule] = useState('');
  const [savingPayment, setSavingPayment] = useState(false);
  const [reviewingPayment, setReviewingPayment] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const isFranchiseAdmin = profile?.role === 'franchise_admin';

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      if (!fromDate || !toDate || fromDate > toDate) {
        throw new Error('Choose a valid date range.');
      }

      const currentProfile = await getProfile(true);
      if (!currentProfile || !['admin', 'franchise_admin'].includes(currentProfile.role)) {
        throw new Error('An admin or franchise admin account is required.');
      }
      setProfile(currentProfile);

      let branchQuery = supabase
        .from('franchise_branches')
        .select('branch_key, display_name, location, royalty_rate, active')
        .order('display_name');
      let scheduleQuery = supabase.from('franchise_royalty_schedules').select('*');
      let duesQuery = supabase
        .from('royalty_dues')
        .select('id, branch_type, day_date, total_sales, royalty_rate, royalty_amount, status')
        .gte('day_date', fromDate)
        .lte('day_date', toDate);
      let paymentsQuery = supabase
        .from('royalty_payments')
        .select('id, branch_type, amount, payment_date, period_from, period_to, payment_method, reference, notes, status, review_note')
        .order('payment_date', { ascending: false })
        .limit(300);
      let pendingQuery = supabase
        .from('royalty_payments')
        .select('id, branch_type, amount, payment_date, period_from, period_to, payment_method, reference, notes, status, review_note')
        .eq('status', 'pending')
        .order('payment_date', { ascending: true });

      if (currentProfile.role === 'franchise_admin') {
        branchQuery = branchQuery.eq('branch_key', currentProfile.branch);
        scheduleQuery = scheduleQuery.eq('branch_type', currentProfile.branch);
        duesQuery = duesQuery.eq('branch_type', currentProfile.branch);
        paymentsQuery = paymentsQuery.eq('branch_type', currentProfile.branch);
        pendingQuery = pendingQuery.eq('branch_type', currentProfile.branch);
      }

      const [
        { data: branchRows, error: branchError },
        { data: scheduleRows, error: scheduleError },
        { data: dueRows, error: dueError },
        { data: paymentRows, error: paymentError },
        { data: pendingRows, error: pendingError },
      ] = await Promise.all([branchQuery, scheduleQuery, duesQuery, paymentsQuery, pendingQuery]);
      if (branchError) throw branchError;
      if (scheduleError) throw scheduleError;
      if (dueError) throw dueError;
      if (paymentError) throw paymentError;
      if (pendingError) throw pendingError;

      setBranches(branchRows || []);
      setSchedules(scheduleRows || []);
      setDues(dueRows || []);
      setPayments(paymentRows || []);
      setPendingPayments(pendingRows || []);
      if (currentProfile.role === 'franchise_admin') {
        setBranchFilter(currentProfile.branch);
      }
    } catch (loadError) {
      setError(loadError.message || 'Unable to load franchise royalty data.');
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const scheduleMap = useMemo(
    () => Object.fromEntries(schedules.map((schedule) => [schedule.branch_type, schedule.frequency])),
    [schedules]
  );
  const visibleBranches = useMemo(
    () => branches.filter((branch) => branchFilter === 'all' || branch.branch_key === branchFilter),
    [branches, branchFilter]
  );
  const dueSummary = useMemo(() => {
    const summary = {};
    visibleBranches.forEach((branch) => {
      const branchDues = dues.filter((due) => due.branch_type === branch.branch_key);
      summary[branch.branch_key] = {
        sales: branchDues.reduce((sum, due) => sum + Number(due.total_sales || 0), 0),
        due: branchDues
          .filter((due) => due.status === 'pending')
          .reduce((sum, due) => sum + Number(due.royalty_amount || 0), 0),
        paid: branchDues
          .filter((due) => due.status === 'paid')
          .reduce((sum, due) => sum + Number(due.royalty_amount || 0), 0),
      };
    });
    return summary;
  }, [dues, visibleBranches]);

  const selectedBranch = visibleBranches.find((branch) => branch.branch_key === branchFilter)
    || visibleBranches[0];
  const selectedSummary = selectedBranch
    ? dueSummary[selectedBranch.branch_key] || { sales: 0, due: 0, paid: 0 }
    : { sales: 0, due: 0, paid: 0 };
  const selectedFrequency = selectedBranch
    ? scheduleDrafts[selectedBranch.branch_key] || scheduleMap[selectedBranch.branch_key] || 'monthly'
    : 'monthly';
  const hasPendingForRange = selectedBranch && pendingPayments.some((payment) =>
    payment.branch_type === selectedBranch.branch_key
    && payment.status === 'pending'
    && payment.period_from === fromDate
    && payment.period_to === toDate
  );

  const changePeriod = (frequency) => {
    const period = periodFor(frequency);
    setFromDate(period.from);
    setToDate(period.to);
  };

  const saveSchedule = async (branchKey) => {
    setError('');
    setNotice('');
    setSavingSchedule(branchKey);
    try {
      const { error: saveError } = await supabase
        .from('franchise_royalty_schedules')
        .upsert({
          branch_type: branchKey,
          frequency: scheduleDrafts[branchKey] || scheduleMap[branchKey] || 'monthly',
          updated_at: new Date().toISOString(),
          updated_by: profile.user.id,
        }, { onConflict: 'branch_type' });
      if (saveError) throw saveError;
      setNotice(`Payment schedule updated for ${branches.find((branch) => branch.branch_key === branchKey)?.display_name || branchKey}.`);
      await loadData();
    } catch (saveError) {
      setError(saveError.message || 'Unable to update the payment schedule.');
    } finally {
      setSavingSchedule('');
    }
  };

  const submitPayment = async (event) => {
    event.preventDefault();
    if (!selectedBranch) return;
    setError('');
    setNotice('');
    if (fromDate > toDate) return setError('The start date must be on or before the end date.');
    if (selectedSummary.due <= 0) return setError('There are no pending royalty dues in this date range.');
    if (hasPendingForRange) return setError('A payment request for this period is already awaiting review.');

    setSavingPayment(true);
    try {
      const { error: insertError } = await supabase.from('royalty_payments').insert({
        branch_type: selectedBranch.branch_key,
        amount: Number(selectedSummary.due.toFixed(2)),
        payment_date: today(),
        period_from: fromDate,
        period_to: toDate,
        payment_method: paymentMethod,
        reference: paymentReference.trim(),
        notes: paymentNotes.trim(),
        status: 'pending',
        submitted_by: profile.user.id,
      });
      if (insertError) throw insertError;
      setPaymentReference('');
      setPaymentNotes('');
      setNotice('Payment recorded and sent to the main admin for approval.');
      await loadData();
    } catch (submitError) {
      setError(submitError.message || 'Unable to submit the payment for approval.');
    } finally {
      setSavingPayment(false);
    }
  };

  const reviewPayment = async (payment, decision) => {
    const reviewNote = decision === 'reject'
      ? window.prompt('Reason for rejecting this payment (optional):') ?? null
      : null;
    if (decision === 'reject' && reviewNote === null) return;
    setError('');
    setNotice('');
    setReviewingPayment(payment.id);
    try {
      const { error: reviewError } = await supabase.rpc('review_franchise_royalty_payment', {
        p_payment_id: payment.id,
        p_decision: decision,
        p_review_note: reviewNote,
      });
      if (reviewError) throw reviewError;
      setNotice(decision === 'approve' ? 'Payment approved and dues marked paid.' : 'Payment request rejected.');
      await loadData();
    } catch (reviewError) {
      setError(reviewError.message || 'Unable to review this payment request.');
    } finally {
      setReviewingPayment('');
    }
  };

  const branchName = (key) =>
    branches.find((branch) => branch.branch_key === key)?.display_name || key;

  return (
    <div className="admin-root">
      <AdminSidebar />
      <main className="admin-main">
        <header className="admin-header royalty-page-header">
          <div>
            <h2>Franchise Royalties</h2>
            <p>
              {isFranchiseAdmin
                ? 'Review sales, pending dues, and submit payment records for approval.'
                : 'Review franchise sales, set payment cycles, and approve submitted payments.'}
            </p>
          </div>
          <button type="button" className="admin-refresh-btn" onClick={() => loadData()}>
            Refresh
          </button>
        </header>

        <section className="admin-content royalty-page-content">
          {error && <div className="royalty-page-message error">{error}</div>}
          {notice && <div className="royalty-page-message success">{notice}</div>}

          <section className="royalty-period-panel glass-light">
            <div className="royalty-period-heading">
              <div>
                <span className="recipe-eyebrow">SALES &amp; DUES PERIOD</span>
                <h3>Choose dates to review</h3>
              </div>
              <div className="royalty-period-presets">
                <button type="button" onClick={() => changePeriod('daily')}>Today</button>
                <button type="button" onClick={() => changePeriod('weekly')}>This week</button>
                <button type="button" onClick={() => changePeriod('monthly')}>This month</button>
                {isFranchiseAdmin && (
                  <button type="button" onClick={() => changePeriod(selectedFrequency)}>Current cycle</button>
                )}
              </div>
            </div>
            <div className="royalty-period-controls">
              {!isFranchiseAdmin && (
                <label className="royalty-control">
                  <span>Franchise branch</span>
                  <select value={branchFilter} onChange={(event) => setBranchFilter(event.target.value)}>
                    <option value="all">All branches</option>
                    {branches.map((branch) => (
                      <option key={branch.branch_key} value={branch.branch_key}>{branch.display_name}</option>
                    ))}
                  </select>
                </label>
              )}
              <label className="royalty-control">
                <span>From</span>
                <input type="date" value={fromDate} max={toDate} onChange={(event) => setFromDate(event.target.value)} />
              </label>
              <label className="royalty-control">
                <span>To</span>
                <input type="date" value={toDate} min={fromDate} onChange={(event) => setToDate(event.target.value)} />
              </label>
            </div>
          </section>

          {loading ? (
            <div className="empty-small">Loading royalty information…</div>
          ) : isFranchiseAdmin ? (
            <div className="royalty-franchise-layout">
              {selectedBranch ? (
                <>
                  <section className="royalty-branch-card glass-light">
                    <div className="royalty-branch-heading">
                      <div>
                        <span className="recipe-eyebrow">YOUR FRANCHISE</span>
                        <h3>{selectedBranch.display_name}</h3>
                        <p>{periodLabel(fromDate, toDate)} · {selectedFrequency} payment schedule</p>
                      </div>
                      <strong className="royalty-rate">{selectedBranch.royalty_rate ?? DEFAULT_ROYALTY_RATE}% royalty</strong>
                    </div>
                    <div className="royalty-stat-grid">
                      <div><span>Total sales</span><strong>{formatCurrency(selectedSummary.sales)}</strong></div>
                      <div><span>Royalty for period</span><strong>{formatCurrency(selectedSummary.due + selectedSummary.paid)}</strong></div>
                      <div className="due"><span>Pending dues</span><strong>{formatCurrency(selectedSummary.due)}</strong></div>
                      <div className="paid"><span>Paid dues</span><strong>{formatCurrency(selectedSummary.paid)}</strong></div>
                    </div>
                  </section>

                  <form className="royalty-submit-card glass-light" onSubmit={submitPayment}>
                    <div>
                      <span className="recipe-eyebrow">PAYMENT RECORD</span>
                      <h3>Submit payment for approval</h3>
                      <p>
                        Amount due for this period: <strong>{formatCurrency(selectedSummary.due)}</strong>.
                        The main admin must approve the record before these dues are marked paid.
                      </p>
                    </div>
                    <div className="royalty-form-grid">
                      <label className="royalty-control">
                        <span>Payment method</span>
                        <select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)}>
                          <option>Cash</option>
                          <option>Bank Transfer</option>
                          <option>Online</option>
                          <option>Cheque</option>
                        </select>
                      </label>
                      <label className="royalty-control">
                        <span>Reference (optional)</span>
                        <input value={paymentReference} onChange={(event) => setPaymentReference(event.target.value)} placeholder="Bank reference / cheque number" />
                      </label>
                      <label className="royalty-control royalty-notes">
                        <span>Notes (optional)</span>
                        <input value={paymentNotes} onChange={(event) => setPaymentNotes(event.target.value)} placeholder="Payment details" />
                      </label>
                    </div>
                    {hasPendingForRange && (
                      <p className="royalty-inline-note">A request for these exact dates is already awaiting admin review.</p>
                    )}
                    <button className="admin-refresh-btn" type="submit" disabled={savingPayment || selectedSummary.due <= 0 || hasPendingForRange}>
                      {savingPayment ? 'Submitting…' : `Submit ${formatCurrency(selectedSummary.due)} for approval`}
                    </button>
                  </form>
                </>
              ) : (
                <div className="empty-small">Your franchise branch could not be found.</div>
              )}
            </div>
          ) : (
            <section className="royalty-admin-overview">
              <div className="royalty-admin-branch-grid">
                {visibleBranches.map((branch) => {
                  const summary = dueSummary[branch.branch_key] || { sales: 0, due: 0, paid: 0 };
                  const frequency = scheduleDrafts[branch.branch_key] || scheduleMap[branch.branch_key] || 'monthly';
                  return (
                    <article className="royalty-branch-card glass-light" key={branch.branch_key}>
                      <div className="royalty-branch-heading">
                        <div>
                          <span className="recipe-eyebrow">{branch.active ? 'ACTIVE FRANCHISE' : 'INACTIVE FRANCHISE'}</span>
                          <h3>{branch.display_name}</h3>
                          <p>{periodLabel(fromDate, toDate)} · {branch.royalty_rate ?? DEFAULT_ROYALTY_RATE}% rate</p>
                        </div>
                        <span className={`royalty-status ${summary.due > 0 ? 'pending' : 'settled'}`}>
                          {summary.due > 0 ? 'Dues pending' : 'Settled'}
                        </span>
                      </div>
                      <div className="royalty-stat-grid">
                        <div><span>Total sales</span><strong>{formatCurrency(summary.sales)}</strong></div>
                        <div><span>Royalty for period</span><strong>{formatCurrency(summary.due + summary.paid)}</strong></div>
                        <div className="due"><span>Pending dues</span><strong>{formatCurrency(summary.due)}</strong></div>
                        <div className="paid"><span>Paid dues</span><strong>{formatCurrency(summary.paid)}</strong></div>
                      </div>
                      <div className="royalty-schedule-form">
                        <label className="royalty-control">
                          <span>Payment frequency</span>
                          <select
                            value={frequency}
                            onChange={(event) => setScheduleDrafts((current) => ({
                              ...current,
                              [branch.branch_key]: event.target.value,
                            }))}
                          >
                            <option value="daily">Daily</option>
                            <option value="weekly">Weekly</option>
                            <option value="monthly">Monthly</option>
                          </select>
                        </label>
                        <button
                          type="button"
                          className="royalty-secondary"
                          onClick={() => saveSchedule(branch.branch_key)}
                          disabled={savingSchedule === branch.branch_key}
                        >
                          {savingSchedule === branch.branch_key ? 'Saving…' : 'Save schedule'}
                        </button>
                      </div>
                    </article>
                  );
                })}
                {!visibleBranches.length && <div className="empty-small">No franchise branches found.</div>}
              </div>

              <section className="royalty-history-panel glass-light">
                <div className="royalty-section-heading">
                  <div>
                    <span className="recipe-eyebrow">ACTION REQUIRED</span>
                    <h3>Payment requests awaiting approval</h3>
                  </div>
                </div>
                {pendingPayments.length ? (
                  <div className="royalty-table-wrap">
                    <table>
                      <thead>
                        <tr><th>Franchise</th><th>Period</th><th>Submitted</th><th>Method / reference</th><th>Amount</th><th>Actions</th></tr>
                      </thead>
                      <tbody>
                        {pendingPayments.map((payment) => (
                          <tr key={payment.id}>
                            <td>{branchName(payment.branch_type)}</td>
                            <td>{payment.period_from && payment.period_to ? periodLabel(payment.period_from, payment.period_to) : '—'}</td>
                            <td>{payment.payment_date}</td>
                            <td>{payment.payment_method || '—'}{payment.reference ? ` · ${payment.reference}` : ''}</td>
                            <td>{formatCurrency(payment.amount)}</td>
                            <td>
                              <div className="royalty-row-actions">
                                <button
                                  type="button"
                                  className="royalty-approve"
                                  onClick={() => reviewPayment(payment, 'approve')}
                                  disabled={reviewingPayment === payment.id}
                                >
                                  Approve
                                </button>
                                <button
                                  type="button"
                                  className="royalty-reject"
                                  onClick={() => reviewPayment(payment, 'reject')}
                                  disabled={reviewingPayment === payment.id}
                                >
                                  Reject
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="recipe-empty">No payment requests are waiting for review.</p>
                )}
              </section>
            </section>
          )}

          <section className="royalty-history-panel glass-light">
            <div className="royalty-section-heading">
              <div>
                <span className="recipe-eyebrow">RECENT ACTIVITY</span>
                <h3>Payment history</h3>
              </div>
              <span className="royalty-history-count">Latest {Math.min(payments.length, 300)} records</span>
            </div>
            {payments.length ? (
              <div className="royalty-table-wrap">
                <table>
                  <thead>
                    <tr><th>Date</th>{!isFranchiseAdmin && <th>Franchise</th>}<th>Period</th><th>Method</th><th>Reference</th><th>Amount</th><th>Status</th><th>Review note</th></tr>
                  </thead>
                  <tbody>
                    {payments.map((payment) => (
                      <tr key={payment.id}>
                        <td>{payment.payment_date || (payment.created_at ? dateLabel(payment.created_at.slice(0, 10)) : '—')}</td>
                        {!isFranchiseAdmin && <td>{branchName(payment.branch_type)}</td>}
                        <td>{payment.period_from && payment.period_to ? periodLabel(payment.period_from, payment.period_to) : '—'}</td>
                        <td>{payment.payment_method || '—'}</td>
                        <td>{payment.reference || '—'}</td>
                        <td>{formatCurrency(payment.amount)}</td>
                        <td><span className={`royalty-status ${payment.status || 'approved'}`}>{payment.status || 'approved'}</span></td>
                        <td>{payment.review_note || payment.notes || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="recipe-empty">No payment history yet.</p>
            )}
          </section>
        </section>
      </main>
    </div>
  );
}
