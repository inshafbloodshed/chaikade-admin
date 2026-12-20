import { useCallback, useEffect, useMemo, useState } from 'react';
import AdminSidebar from '../components/AdminSidebar';
import { getProfile } from '../lib/auth';
import { supabase } from '../lib/supabase';
import { getCurrentBusinessDate } from '../lib/businessDay';
import './Expenses.css';

const localDate = () => getCurrentBusinessDate();

const firstOfMonth = () => {
  return `${getCurrentBusinessDate().slice(0, 7)}-01`;
};

const emptyEmployee = () => ({ id: '', name: '', phone: '', daily_salary: '' });
const emptyExpense = () => ({ description: '', amount: '' });

function currency(value) {
  return `Rs. ${Number(value || 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatDate(value) {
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
  const [employees, setEmployees] = useState([]);
  const [salaryRecords, setSalaryRecords] = useState([]);
  const [dailySalaryRecords, setDailySalaryRecords] = useState([]);
  const [otherExpenses, setOtherExpenses] = useState([]);
  const [selectedDate, setSelectedDate] = useState(localDate);
  const [historyFrom, setHistoryFrom] = useState(firstOfMonth);
  const [historyTo, setHistoryTo] = useState(localDate);
  const [employeeModal, setEmployeeModal] = useState(false);
  const [employeeForm, setEmployeeForm] = useState(emptyEmployee);
  const [employeeSaving, setEmployeeSaving] = useState(false);
  const [expenseForm, setExpenseForm] = useState(emptyExpense);
  const [expenseSaving, setExpenseSaving] = useState(false);
  const [avoidTarget, setAvoidTarget] = useState(null);
  const [avoidNote, setAvoidNote] = useState('');
  const [salarySavingId, setSalarySavingId] = useState('');
  const [selectedHistory, setSelectedHistory] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const isFranchiseAdmin = profile?.role === 'franchise_admin';

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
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
      let employeeQuery = supabase
        .from('employees')
        .select('id, employee_code, branch_type, name, phone, daily_salary, active, created_at')
        .order('name');
      let salaryQuery = supabase
        .from('employee_salary_records')
        .select('id, employee_id, branch_type, event_date, status, amount, note, created_at, employees(employee_code, name, phone, daily_salary)')
        .gte('event_date', historyFrom)
        .lte('event_date', historyTo)
        .order('event_date', { ascending: false })
        .order('created_at', { ascending: false });
      let dailySalaryQuery = supabase
        .from('employee_salary_records')
        .select('id, employee_id, branch_type, event_date, status, amount, note, created_at')
        .eq('event_date', selectedDate);
      let otherQuery = supabase
        .from('other_expenses')
        .select('id, branch_type, expense_date, description, amount, created_at')
        .gte('expense_date', historyFrom)
        .lte('expense_date', historyTo)
        .order('expense_date', { ascending: false })
        .order('created_at', { ascending: false });

      if (currentProfile.role === 'franchise_admin') {
        branchQuery = branchQuery.eq('branch_key', scopedBranch);
        employeeQuery = employeeQuery.eq('branch_type', scopedBranch);
        salaryQuery = salaryQuery.eq('branch_type', scopedBranch);
        dailySalaryQuery = dailySalaryQuery.eq('branch_type', scopedBranch);
        otherQuery = otherQuery.eq('branch_type', scopedBranch);
      } else if (scopedBranch !== 'all') {
        employeeQuery = employeeQuery.eq('branch_type', scopedBranch);
        salaryQuery = salaryQuery.eq('branch_type', scopedBranch);
        dailySalaryQuery = dailySalaryQuery.eq('branch_type', scopedBranch);
        otherQuery = otherQuery.eq('branch_type', scopedBranch);
      }

      const [
        { data: branchRows, error: branchError },
        { data: employeeRows, error: employeeError },
        { data: salaryRows, error: salaryError },
        { data: dailySalaryRows, error: dailySalaryError },
        { data: otherRows, error: otherError },
      ] = await Promise.all([branchQuery, employeeQuery, salaryQuery, dailySalaryQuery, otherQuery]);
      if (branchError) throw branchError;
      if (employeeError) throw employeeError;
      if (salaryError) throw salaryError;
      if (dailySalaryError) throw dailySalaryError;
      if (otherError) throw otherError;

      const branchOptions = [
        { key: 'main', label: 'Main Branch' },
        ...(branchRows || []).map((branch) => ({
          key: branch.branch_key,
          label: branch.display_name || branch.branch_key,
        })),
      ].filter((branch, index, list) => list.findIndex((item) => item.key === branch.key) === index);
      setBranches(branchOptions);
      setEmployees(employeeRows || []);
      setSalaryRecords(salaryRows || []);
      setDailySalaryRecords(dailySalaryRows || []);
      setOtherExpenses(otherRows || []);
      if (currentProfile.role === 'franchise_admin') {
        setBranchKey(currentProfile.branch);
      } else if (scopedBranch !== 'all' && !branchOptions.some((branch) => branch.key === scopedBranch)) {
        setBranchKey('main');
      }
    } catch (loadError) {
      setError(loadError.message || 'Unable to load expense information.');
    } finally {
      setLoading(false);
    }
  }, [branchKey, historyFrom, historyTo, selectedDate]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const activeEmployees = useMemo(
    () => employees.filter((employee) => employee.active),
    [employees]
  );
  const recordsByEmployee = useMemo(
    () => Object.fromEntries(
      dailySalaryRecords
        .filter((record) => record.event_date === selectedDate)
        .map((record) => [record.employee_id, record])
    ),
    [dailySalaryRecords, selectedDate]
  );
  const historyItems = useMemo(() => [
    ...salaryRecords.map((record) => ({
      ...record,
      kind: 'salary',
      title: record.employees?.name || 'Employee',
      subtitle: `${record.employees?.employee_code || 'Employee'} · ${record.status === 'paid' ? 'Salary paid' : 'Absent / leave'}`,
    })),
    ...otherExpenses.map((expense) => ({
      ...expense,
      kind: 'other',
      event_date: expense.expense_date,
      title: expense.description,
      subtitle: `${branches.find((branch) => branch.key === expense.branch_type)?.label || expense.branch_type} · Other expense`,
    })),
  ].sort((a, b) => {
    const dateOrder = b.event_date.localeCompare(a.event_date);
    return dateOrder || new Date(b.created_at) - new Date(a.created_at);
  }), [salaryRecords, otherExpenses, branches]);

  const totals = useMemo(() => ({
    paidSalary: salaryRecords
      .filter((record) => record.status === 'paid')
      .reduce((sum, record) => sum + Number(record.amount || 0), 0),
    other: otherExpenses.reduce((sum, expense) => sum + Number(expense.amount || 0), 0),
    avoided: salaryRecords.filter((record) => record.status === 'avoided').length,
  }), [salaryRecords, otherExpenses]);

  const addEmployee = () => {
    if (branchKey === 'all') {
      setError('Select a branch before adding an employee.');
      return;
    }
    setEmployeeForm(emptyEmployee());
    setError('');
    setNotice('');
    setEmployeeModal(true);
  };

  const editEmployee = (employee) => {
    setEmployeeForm({
      id: employee.id,
      name: employee.name,
      phone: employee.phone,
      daily_salary: String(employee.daily_salary),
    });
    setError('');
    setNotice('');
    setEmployeeModal(true);
  };

  const saveEmployee = async (event) => {
    event.preventDefault();
    setError('');
    const name = employeeForm.name.trim();
    const phone = employeeForm.phone.trim();
    const dailySalary = Number(employeeForm.daily_salary);
    if (!name || !phone) return setError('Employee name and mobile number are required.');
    if (!Number.isFinite(dailySalary) || dailySalary <= 0) {
      return setError('Enter a daily salary greater than zero.');
    }
    setEmployeeSaving(true);
    try {
      const employeeData = {
        name,
        phone,
        daily_salary: dailySalary,
        updated_at: new Date().toISOString(),
      };
      const query = employeeForm.id
        ? supabase.from('employees').update(employeeData).eq('id', employeeForm.id)
        : supabase.from('employees').insert({ ...employeeData, branch_type: branchKey });
      const { error: saveError } = await query;
      if (saveError) throw saveError;
      setEmployeeModal(false);
      setNotice(employeeForm.id ? 'Employee details updated.' : 'Employee added.');
      await loadData();
    } catch (saveError) {
      setError(saveError.message || 'Unable to save employee.');
    } finally {
      setEmployeeSaving(false);
    }
  };

  const saveSalaryRecord = async (employee, status, note = '') => {
    setError('');
    setNotice('');
    setSalarySavingId(employee.id);
    try {
      const { error: saveError } = await supabase.from('employee_salary_records').insert({
        employee_id: employee.id,
        branch_type: employee.branch_type,
        event_date: selectedDate,
        status,
        amount: status === 'paid' ? Number(employee.daily_salary) : 0,
        note: note.trim() || null,
        created_by: profile.user.id,
      });
      if (saveError) throw saveError;
      setAvoidTarget(null);
      setAvoidNote('');
      setNotice(status === 'paid'
        ? `Salary payment recorded for ${employee.name}.`
        : `Absence / leave recorded for ${employee.name}.`);
      await loadData();
    } catch (saveError) {
      setError(saveError.message || 'Unable to record this salary action.');
    } finally {
      setSalarySavingId('');
    }
  };

  const saveOtherExpense = async (event) => {
    event.preventDefault();
    setError('');
    setNotice('');
    const description = expenseForm.description.trim();
    const amount = Number(expenseForm.amount);
    if (!description) return setError('Enter an expense description.');
    if (!Number.isFinite(amount) || amount <= 0) return setError('Enter an amount greater than zero.');
    setExpenseSaving(true);
    try {
      const { error: saveError } = await supabase.from('other_expenses').insert({
        branch_type: branchKey,
        expense_date: selectedDate,
        description,
        amount,
        created_by: profile.user.id,
      });
      if (saveError) throw saveError;
      setExpenseForm(emptyExpense());
      setNotice('Other expense recorded.');
      await loadData();
    } catch (saveError) {
      setError(saveError.message || 'Unable to record this expense.');
    } finally {
      setExpenseSaving(false);
    }
  };

  const branchLabel = branches.find((branch) => branch.key === branchKey)?.label || branchKey;
  const canAddExpense = branchKey !== 'all';

  return (
    <div className="admin-root expenses-page">
      <AdminSidebar />
      <main className="admin-main">
        <header className="admin-header expenses-header">
          <div>
            <span className="expenses-eyebrow">DAILY COST MANAGEMENT</span>
            <h2>Expenses</h2>
            <p>Manage employee salaries, record daily operating costs, and review expense history. Business dates follow the 3 PM–3 AM shop day.</p>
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
              <span>Work / expense date</span>
              <input type="date" value={selectedDate} onChange={(event) => setSelectedDate(event.target.value)} />
            </label>
          </div>
        </header>

        <section className="admin-content expenses-content">
          {error && <div className="expenses-message error" role="alert">{error}</div>}
          {notice && <div className="expenses-message success" role="status">{notice}</div>}

          <div className="expenses-summary">
            <article className="expenses-summary-card">
              <span className="expenses-summary-icon salary" aria-hidden="true">$</span>
              <div><span>Salary paid · date range</span><strong>{currency(totals.paidSalary)}</strong></div>
            </article>
            <article className="expenses-summary-card">
              <span className="expenses-summary-icon other" aria-hidden="true">↗</span>
              <div><span>Other expenses · date range</span><strong>{currency(totals.other)}</strong></div>
            </article>
            <article className="expenses-summary-card">
              <span className="expenses-summary-icon avoided" aria-hidden="true">–</span>
              <div><span>Absences / leave · date range</span><strong>{totals.avoided}</strong></div>
            </article>
          </div>

          <div className="expenses-section-heading">
            <div>
              <span className="expenses-eyebrow">TEAM PAYROLL</span>
              <h3>Employees · {branchLabel}</h3>
              <p>Daily salary actions for {formatDate(selectedDate)}.</p>
            </div>
            <button type="button" className="expenses-primary-button" onClick={addEmployee} disabled={!canAddExpense}>
              <span aria-hidden="true">+</span> Add employee
            </button>
          </div>
          {!canAddExpense && <p className="expenses-hint">Choose a specific branch to add an employee or record expenses.</p>}

          {loading ? (
            <div className="expenses-empty">Loading employees and expense history…</div>
          ) : activeEmployees.length === 0 ? (
            <div className="expenses-empty">
              <span className="expenses-empty-icon" aria-hidden="true">♙</span>
              <h3>No active employees</h3>
              <p>Add an employee to manage their daily salary and attendance.</p>
            </div>
          ) : (
            <div className="employee-grid">
              {activeEmployees.map((employee) => {
                const record = recordsByEmployee[employee.id];
                const isSaving = salarySavingId === employee.id;
                return (
                  <article className="employee-card" key={employee.id}>
                    <div className="employee-card-heading">
                      <span className="employee-avatar" aria-hidden="true">
                        {employee.name.trim().slice(0, 1).toUpperCase()}
                      </span>
                      <div className="employee-card-name">
                        <span className="employee-code">{employee.employee_code}</span>
                        <h4>{employee.name}</h4>
                        <p>{employee.phone}</p>
                      </div>
                      {record && (
                        <span className={`employee-daily-status ${record.status}`}>
                          {record.status === 'paid' ? 'Paid today' : 'Avoided today'}
                        </span>
                      )}
                    </div>
                    <div className="employee-salary-line">
                      <div><span>Daily salary</span><strong>{currency(employee.daily_salary)}</strong></div>
                      <button type="button" className="employee-edit-button" onClick={() => editEmployee(employee)} aria-label={`Edit ${employee.name}`}>
                        Edit
                      </button>
                    </div>
                    {record?.status === 'avoided' && record.note && (
                      <p className="employee-avoid-note">Note: {record.note}</p>
                    )}
                    {!record ? (
                      <div className="employee-actions">
                        <button
                          type="button"
                          className="employee-pay-button"
                          onClick={() => saveSalaryRecord(employee, 'paid')}
                          disabled={isSaving}
                        >
                          {isSaving ? 'Saving…' : 'Pay salary'}
                        </button>
                        <button
                          type="button"
                          className="employee-avoid-button"
                          onClick={() => {
                            setAvoidTarget(employee);
                            setAvoidNote('');
                          }}
                          disabled={isSaving}
                        >
                          Avoid
                        </button>
                      </div>
                    ) : (
                      <div className="employee-recorded-note">
                        {record.status === 'paid'
                          ? `${currency(record.amount)} recorded for this day.`
                          : 'No salary recorded for this day.'}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}

          <section className="other-expense-section">
            <div className="expenses-section-heading">
              <div>
                <span className="expenses-eyebrow">OPERATING COSTS</span>
                <h3>Other expenses</h3>
                <p>Record non-salary expenses for {formatDate(selectedDate)}.</p>
              </div>
            </div>
            <form className="other-expense-form" onSubmit={saveOtherExpense}>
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
            ) : historyItems.length === 0 ? (
              <div className="expenses-empty compact">No salary or other expense records in this date range.</div>
            ) : (
              <div className="expense-history-list">
                {historyItems.map((item) => (
                  <button
                    type="button"
                    className="expense-history-row"
                    key={`${item.kind}-${item.id}`}
                    onClick={() => setSelectedHistory(item)}
                  >
                    <span className={`expense-history-icon ${item.kind}`} aria-hidden="true">
                      {item.kind === 'salary' ? '$' : '↗'}
                    </span>
                    <span className="expense-history-copy">
                      <strong>{item.title}</strong>
                      <small>{item.subtitle} · {formatDate(item.event_date)}</small>
                    </span>
                    <span className={`expense-history-amount ${item.status === 'avoided' ? 'muted' : ''}`}>
                      {item.status === 'avoided' ? 'No pay' : currency(item.amount)}
                    </span>
                    <span className="expense-history-arrow" aria-hidden="true">›</span>
                  </button>
                ))}
              </div>
            )}
          </section>
        </section>
      </main>

      {employeeModal && (
        <div className="expenses-modal-backdrop" onClick={() => !employeeSaving && setEmployeeModal(false)}>
          <form
            className="expenses-modal-card"
            onSubmit={saveEmployee}
            onClick={(event) => event.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="employee-modal-title"
          >
            <div className="expenses-modal-heading">
              <span className="expenses-modal-icon" aria-hidden="true">♙</span>
              <div>
                <span className="expenses-eyebrow">{employeeForm.id ? 'EMPLOYEE PROFILE' : 'NEW TEAM MEMBER'}</span>
                <h3 id="employee-modal-title">{employeeForm.id ? 'Edit employee' : 'Add employee'}</h3>
                <p>Enter employee details and their daily salary.</p>
              </div>
              <button type="button" className="expenses-close-button" onClick={() => setEmployeeModal(false)} disabled={employeeSaving} aria-label="Close">×</button>
            </div>
            {employeeForm.id && (
              <div className="employee-code-preview"><span>Employee ID</span><strong>{employees.find((employee) => employee.id === employeeForm.id)?.employee_code}</strong></div>
            )}
            <label className="expenses-control">
              <span>Employee name</span>
              <input value={employeeForm.name} onChange={(event) => setEmployeeForm((current) => ({ ...current, name: event.target.value }))} autoComplete="name" maxLength={100} required />
            </label>
            <label className="expenses-control">
              <span>Mobile number</span>
              <input type="tel" value={employeeForm.phone} onChange={(event) => setEmployeeForm((current) => ({ ...current, phone: event.target.value }))} autoComplete="tel" maxLength={40} required />
            </label>
            <label className="expenses-control">
              <span>Daily salary (Rs.)</span>
              <input type="number" min="0.01" step="0.01" value={employeeForm.daily_salary} onChange={(event) => setEmployeeForm((current) => ({ ...current, daily_salary: event.target.value }))} required />
            </label>
            {error && <p className="expenses-message error" role="alert">{error}</p>}
            <div className="expenses-modal-actions">
              <button type="button" className="expenses-secondary-button" onClick={() => setEmployeeModal(false)} disabled={employeeSaving}>Cancel</button>
              <button type="submit" className="expenses-primary-button" disabled={employeeSaving}>{employeeSaving ? 'Saving…' : employeeForm.id ? 'Save changes' : 'Save employee'}</button>
            </div>
          </form>
        </div>
      )}

      {avoidTarget && (
        <div className="expenses-modal-backdrop" onClick={() => setAvoidTarget(null)}>
          <form
            className="expenses-modal-card compact-modal"
            onSubmit={(event) => {
              event.preventDefault();
              saveSalaryRecord(avoidTarget, 'avoided', avoidNote);
            }}
            onClick={(event) => event.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="avoid-modal-title"
          >
            <div className="expenses-modal-heading">
              <span className="expenses-modal-icon avoid" aria-hidden="true">–</span>
              <div>
                <span className="expenses-eyebrow">DAILY ATTENDANCE</span>
                <h3 id="avoid-modal-title">Record absence or leave</h3>
                <p>{avoidTarget.name} · {formatDate(selectedDate)}</p>
              </div>
            </div>
            <label className="expenses-control">
              <span>Note (optional)</span>
              <textarea value={avoidNote} onChange={(event) => setAvoidNote(event.target.value)} maxLength={500} placeholder="e.g. Sick leave, approved day off" rows={4} />
            </label>
            {error && <p className="expenses-message error" role="alert">{error}</p>}
            <div className="expenses-modal-actions">
              <button type="button" className="expenses-secondary-button" onClick={() => setAvoidTarget(null)} disabled={salarySavingId === avoidTarget.id}>Cancel</button>
              <button type="submit" className="expenses-primary-button" disabled={salarySavingId === avoidTarget.id}>{salarySavingId === avoidTarget.id ? 'Saving…' : 'Done'}</button>
            </div>
          </form>
        </div>
      )}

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
              <span className={`expenses-modal-icon ${selectedHistory.kind}`} aria-hidden="true">
                {selectedHistory.kind === 'salary' ? '$' : '↗'}
              </span>
              <div>
                <span className="expenses-eyebrow">{selectedHistory.kind === 'salary' ? 'SALARY / ATTENDANCE' : 'OTHER EXPENSE'}</span>
                <h3 id="history-detail-title">{selectedHistory.title}</h3>
                <p>{formatDate(selectedHistory.event_date)}</p>
              </div>
              <button type="button" className="expenses-close-button" onClick={() => setSelectedHistory(null)} aria-label="Close">×</button>
            </div>
            <div className="expense-detail-list">
              {selectedHistory.kind === 'salary' ? (
                <>
                  <div><span>Employee ID</span><strong>{selectedHistory.employees?.employee_code || '—'}</strong></div>
                  <div><span>Employee</span><strong>{selectedHistory.employees?.name || '—'}</strong></div>
                  <div><span>Mobile</span><strong>{selectedHistory.employees?.phone || '—'}</strong></div>
                  <div><span>Daily salary</span><strong>{currency(selectedHistory.employees?.daily_salary)}</strong></div>
                  <div><span>Record</span><strong className={`detail-status ${selectedHistory.status}`}>{selectedHistory.status === 'paid' ? 'Salary paid' : 'Absent / leave'}</strong></div>
                  <div><span>Salary expense</span><strong>{currency(selectedHistory.amount)}</strong></div>
                  <div><span>Note</span><strong>{selectedHistory.note || '—'}</strong></div>
                </>
              ) : (
                <>
                  <div><span>Description</span><strong>{selectedHistory.description}</strong></div>
                  <div><span>Branch</span><strong>{branches.find((branch) => branch.key === selectedHistory.branch_type)?.label || selectedHistory.branch_type}</strong></div>
                  <div><span>Amount</span><strong>{currency(selectedHistory.amount)}</strong></div>
                  <div><span>Date</span><strong>{formatDate(selectedHistory.expense_date)}</strong></div>
                  <div><span>Recorded at</span><strong>{new Date(selectedHistory.created_at).toLocaleString()}</strong></div>
                </>
              )}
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
