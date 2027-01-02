import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { supabase } from '../lib/supabase';
import AdminSidebar from '../components/AdminSidebar';
import { getProfile } from '../lib/auth';
import { fetchAllRows } from '../lib/fetchAllRows';
import { calculatePurchaseProfit, calculateCashAvailable } from '../lib/purchaseProfit';
import { calculateRecipeCostEstimate } from '../lib/recipeCostEstimate';
import { isInCurrentPeriod, isPurchaseInCurrentPeriod, loadCurrentPeriods } from '../lib/currentPeriods';
import { startDashboardLiveRefresh } from '../lib/dashboardLiveRefresh';
import { getReportOpeningBalanceKey } from '../lib/reportOpeningBalance';
import './Reports.css';
import {
  addCalendarDays,
  getBusinessDayTimestampRange,
  getCurrentBusinessDate,
  isWithinBusinessDayRange,
} from '../lib/businessDay';

const REPORT_REFRESH_OPTIONS = {
  tables: ['orders', 'order_items', 'purchases', 'purchase_items', 'petty_cash_expenses', 'other_expenses', 'wastage', 'day_end', 'report_opening_balances', 'admin_product_recipes', 'products'],
  events: ['INSERT', 'UPDATE', 'DELETE'],
};

function OpeningBalanceForm({ periodKey, amount, onSaved }) {
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const value = draft ?? (amount === null ? '' : String(amount));

  const save = async (event) => {
    event.preventDefault();
    if (!/^\d{1,10}(\.\d{1,2})?$/.test(value)) {
      setError('Enter an amount from 0 to 9999999999.99 with at most two decimal places.');
      return;
    }
    setError('');
    setSuccess('');
    setSaving(true);
    try {
      const { error: saveError } = await supabase.from('report_opening_balances').upsert({
        period_key: periodKey,
        amount: Number(value),
        updated_at: new Date().toISOString(),
      });
      if (saveError) throw saveError;
      await onSaved();
      setDraft(null);
      setSuccess('Opening balance saved.');
    } catch (saveError) {
      setError(`Unable to save opening balance: ${saveError.message}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="panel glass-light reports-opening-balance" onSubmit={save}>
      <div>
        <h4>Opening cash balance</h4>
        <p>Enter the cash in hand at the start of this period, before purchases. Main-branch and warehouse GRNs are deducted below. Other ranges and open periods have separate balances; no balance is carried forward automatically.</p>
        {amount === null && <p>No balance saved for this period; the estimate uses Rs. 0.00.</p>}
      </div>
      <div className="reports-opening-controls">
        <div className="filter-group">
          <label htmlFor="report-opening-balance">Opening balance (Rs.)</label>
          <input id="report-opening-balance" type="number" min="0" max="9999999999.99" step="0.01" required disabled={saving} value={value}
            onChange={(event) => { setDraft(event.target.value); setSuccess(''); }} />
        </div>
        <button className="reports-refresh" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save balance'}</button>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      {success && <p role="status">{success}</p>}
    </form>
  );
}

export default function Reports() {
  const initialBusinessDate = getCurrentBusinessDate();
  const [fromDate, setFromDate] = useState(initialBusinessDate);
  const [toDate, setToDate] = useState(initialBusinessDate);
  const [currentPeriod, setCurrentPeriod] = useState(true);
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [loadedSelection, setLoadedSelection] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const [expenseLoadError, setExpenseLoadError] = useState('');
  const [ordersLoadError, setOrdersLoadError] = useState('');
  const [purchasesLoadError, setPurchasesLoadError] = useState('');
  const [reportLoadError, setReportLoadError] = useState('');
  const [recipeCostError, setRecipeCostError] = useState('');
  const [recipeCost, setRecipeCost] = useState(null);
  const loadRequestRef = useRef(0);
  const loadDataRef = useRef(null);
  const [openingBalance, setOpeningBalance] = useState({ key: '', amount: null });

  const [orders, setOrders] = useState([]);
  const [orderItems, setOrderItems] = useState([]);
  const [purchases, setPurchases] = useState([]);
  const [purchaseItems, setPurchaseItems] = useState([]);
  const [pettyExpenses, setPettyExpenses] = useState([]);
  const [otherExpenses, setOtherExpenses] = useState([]);
  const [wastage, setWastage] = useState([]);
  // ---- Load ----
  const loadData = useCallback(async (showLoader = true) => {
    if (showLoader) setLoading(true);
    setRefreshing(true);
    const requestId = ++loadRequestRef.current;
    try {
    if (!fromDate || !toDate || fromDate > toDate) throw new Error('Choose a valid business-date range.');
    const currentProfile = await getProfile(true);
    if (requestId !== loadRequestRef.current) return;
    if (!currentProfile || !['admin', 'franchise_admin'].includes(currentProfile.role)) {
      throw new Error('Unable to determine report access.');
    }
    if (currentProfile.role === 'franchise_admin' && (!currentProfile.branch || currentProfile.branch === 'all')) {
      throw new Error('No valid branch is assigned to this account.');
    }
    setProfile(currentProfile);
    const scopedBranch =
      currentProfile?.role === 'franchise_admin'
        ? currentProfile.branch
        : 'main';

    const { startIso: rangeStartIso, endExclusiveIso: toIso } =
      getBusinessDayTimestampRange(fromDate, toDate);
    const periods = currentPeriod
      ? await loadCurrentPeriods(supabase, getCurrentBusinessDate(), scopedBranch)
      : null;
    const fromIso = periods?.startIso || rangeStartIso;
    const openingKey = currentProfile.role === 'admin'
      ? getReportOpeningBalanceKey(fromDate, toDate, periods)
      : '';

    const createOrdersQuery = () => {
      let query = supabase
        .from('orders')
        .select('*, order_items(*)')
        .neq('status', 'cancelled')
        .or(`and(pending_takeaway.eq.false,created_at.gte.${fromIso},created_at.lt.${toIso}),and(pending_takeaway.eq.true,status.eq.completed,updated_at.gte.${fromIso},updated_at.lt.${toIso})`)
        .order('id', { ascending: true });
      if (scopedBranch === 'main') {
        query = query.or('branch_type.eq.main,branch_type.is.null');
      } else {
        query = query.eq('branch_type', scopedBranch);
      }
      return query;
    };
    let pettyQ = supabase
      .from('petty_cash_expenses')
      .select('*')
      .gte('created_at', fromIso)
      .lt('created_at', toIso)
      .order('id', { ascending: true });
    let wastageQ = supabase
      .from('wastage')
      .select('*')
      .gte('created_at', fromIso)
      .lt('created_at', toIso)
      .order('id', { ascending: true });
    const createExpensesQuery = () => {
      let query = supabase
        .from('other_expenses')
        .select('branch_type, expense_date, created_at, amount')
        .order('id', { ascending: true });
      query = periods
        ? query.gte('created_at', fromIso).lt('created_at', toIso)
        : query.gte('expense_date', fromDate).lte('expense_date', toDate);
      query = query.eq('branch_type', scopedBranch);
      return query;
    };
    const createPurchasesQuery = () => {
      let query = supabase
        .from('purchases')
        .select('*, purchase_items(*)')
        .order('id', { ascending: true });
      query = periods
        ? query.gte('created_at', fromIso).lt('created_at', toIso)
        : query.gte('purchase_date', fromDate).lte('purchase_date', toDate);
      if (scopedBranch === 'main') {
        query = query.or('branch_type.eq.main,branch_type.eq.warehouse,branch_type.is.null');
      } else {
        query = query.eq('branch_type', scopedBranch);
      }
      return query;
    };
    const createCostPurchasesQuery = () => {
      let query = supabase.from('purchases')
        .select('id, grn_number, purchase_date, created_at, branch_type, purchase_items(product_id, unit, unit_price)')
        .lte('purchase_date', toDate)
        .order('id', { ascending: true });
      return scopedBranch === 'main'
        ? query.or('branch_type.eq.main,branch_type.eq.warehouse,branch_type.is.null')
        : query.eq('branch_type', scopedBranch);
    };
    if (scopedBranch === 'main') {
      pettyQ = pettyQ.or('branch_type.eq.main,branch_type.is.null');
      wastageQ = wastageQ.or('branch_type.eq.main,branch_type.is.null');
    } else {
      pettyQ = pettyQ.eq('branch_type', scopedBranch);
      wastageQ = wastageQ.eq('branch_type', scopedBranch);
    }

    const [
      { data: ordersData, error: ordersError },
      { data: pettyData, error: pettyError },
      { data: wastageData, error: wastageError },
      { data: otherExpensesData, error: otherExpensesError },
      { data: purchasesData, error: purchasesError },
      { data: openingData, error: openingError },
      { data: costData, error: costError },
    ] = await Promise.all([
      fetchAllRows(createOrdersQuery).then(
        (data) => ({ data, error: null }),
        (error) => ({ data: null, error })
      ),
      fetchAllRows(() => pettyQ).then(
        (data) => ({ data, error: null }),
        (error) => ({ data: null, error })
      ),
      fetchAllRows(() => wastageQ).then(
        (data) => ({ data, error: null }),
        (error) => ({ data: null, error })
      ),
      fetchAllRows(createExpensesQuery).then(
        (data) => ({ data, error: null }),
        (error) => ({ data: null, error })
      ),
      fetchAllRows(createPurchasesQuery).then(
        (data) => ({ data, error: null }),
        (error) => ({ data: null, error })
      ),
      openingKey
        ? supabase.from('report_opening_balances').select('amount').eq('period_key', openingKey).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      Promise.all([
        fetchAllRows(() => supabase.from('admin_product_recipes')
          .select('id, branch_type, trigger_product_id, raw_product_id, qty_per_unit').order('id')),
        fetchAllRows(() => supabase.from('products').select('id, name, unit').order('id')),
        fetchAllRows(createCostPurchasesQuery),
      ]).then(
        (data) => ({ data, error: null }),
        (error) => ({ data: null, error })
      ),
    ]);
    if (requestId !== loadRequestRef.current) return;
    if (pettyError || wastageError || openingError) {
      throw pettyError || wastageError || openingError;
    }
    setOrdersLoadError(ordersError ? `Unable to load sales: ${ordersError.message}` : '');
    setPurchasesLoadError(purchasesError ? `Unable to load GRN purchases: ${purchasesError.message}` : '');
    const businessOrders = (ordersData || [])
      .map((order) => order.pending_takeaway
        ? { ...order, created_at: order.updated_at }
        : order)
      .filter((order) => periods
        ? isInCurrentPeriod(order.created_at, order.branch_type, periods)
        : isWithinBusinessDayRange(order.created_at, fromDate, toDate));
    const businessPettyData = (pettyData || []).filter((expense) =>
      periods ? isInCurrentPeriod(expense.created_at, expense.branch_type, periods)
        : isWithinBusinessDayRange(expense.created_at, fromDate, toDate)
    );
    const businessWastageData = (wastageData || []).filter((item) =>
      periods ? isInCurrentPeriod(item.created_at, item.branch_type, periods)
        : isWithinBusinessDayRange(item.created_at, fromDate, toDate)
    );
    const businessPurchases = (purchasesData || []).filter((purchase) =>
      !periods || isPurchaseInCurrentPeriod(purchase, scopedBranch, periods)
    );
    const businessOtherExpenses = (otherExpensesData || []).filter((expense) =>
      !periods || isInCurrentPeriod(expense.created_at, expense.branch_type, periods)
    );
    setReportLoadError('');
    setExpenseLoadError(
      otherExpensesError
        ? `Unable to load expenses: ${otherExpensesError.message}`
        : ''
    );

    // Flatten order_items
    const oi = [];
    businessOrders.forEach((o) => {
      (o.order_items || []).forEach((it) => {
        oi.push({
          ...it,
          order_id: o.id,
          order_type: o.order_type,
          payment_method: o.payment_method,
          branch_type: o.branch_type || 'main',
          created_at: o.created_at,
        });
      });
    });

    try {
      if (costError) throw costError;
      if (ordersError) throw ordersError;
      setRecipeCost(calculateRecipeCostEstimate(oi, costData[0], costData[1], costData[2], scopedBranch));
      setRecipeCostError('');
    } catch (error) {
      setRecipeCost(null);
      setRecipeCostError(`Unable to calculate recipe COGS: ${error.message || 'Unknown error.'}`);
    }

    // Flatten purchase_items
    const pi = [];
    businessPurchases.forEach((p) => {
      (p.purchase_items || []).forEach((it) => {
        pi.push({
          ...it,
          purchase_id: p.id,
          purchase_date: p.purchase_date,
          branch_type: p.branch_type || 'main',
        });
      });
    });

    setOrders(businessOrders);
    setOrderItems(oi);
    setPurchases(businessPurchases);
    setPurchaseItems(pi);
    setPettyExpenses(businessPettyData);
    setWastage(businessWastageData);
    setOtherExpenses(businessOtherExpenses);
    setOpeningBalance({ key: openingKey, amount: openingData ? Number(openingData.amount) : null });
    if (!ordersError && !purchasesError && !otherExpensesError) {
      setLastUpdated(new Date());
      setLoadedSelection(JSON.stringify([fromDate, toDate, currentPeriod]));
    }
    } catch (error) {
      if (requestId === loadRequestRef.current) setReportLoadError(`Unable to load report: ${error.message}`);
    } finally {
      if (requestId === loadRequestRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [fromDate, toDate, currentPeriod]);

  useEffect(() => {
    loadDataRef.current = loadData;
    setLoading(true);
    setLastUpdated(null);
    const stop = startDashboardLiveRefresh(supabase, () => loadData(false), REPORT_REFRESH_OPTIONS);
    return () => {
      stop();
      loadRequestRef.current += 1;
    };
  }, [loadData]);

  useEffect(() => {
    if (!currentPeriod) return;
    const syncDate = () => {
      const date = getCurrentBusinessDate();
      setFromDate((previous) => previous === date ? previous : date);
      setToDate((previous) => previous === date ? previous : date);
    };
    const interval = setInterval(syncDate, 15000);
    document.addEventListener('visibilitychange', syncDate);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', syncDate);
    };
  }, [currentPeriod]);

  const isFranchiseAdmin = profile?.role === 'franchise_admin';

  // ---- Product cost map from purchase_items ----
  const productCostMap = useMemo(() => {
    const sums = {};
    purchaseItems.forEach((it) => {
      const key = (it.item_name || '').toLowerCase();
      if (!sums[key]) sums[key] = { qty: 0, cost: 0 };
      sums[key].qty += Number(it.qty || 0);
      sums[key].cost += Number(it.unit_price || 0) * Number(it.qty || 0);
    });
    const map = {};
    Object.entries(sums).forEach(([name, s]) => {
      map[name] = s.qty > 0 ? s.cost / s.qty : 0;
    });
    return map;
  }, [purchaseItems]);

  // ---- Compute P&L report ----
  const report = useMemo(() => {
    const getUnitCost = (productName) => {
      const key = (productName || '').toLowerCase();
      return productCostMap[key] ?? 0;
    };
    const revenue = orders.reduce((s, o) => s + Number(o.total || 0), 0);
    const subtotal = orders.reduce((s, o) => s + Number(o.subtotal || 0), 0);
    const discount = orders.reduce((s, o) => s + Number(o.discount || 0), 0);

    let wastageLoss = 0;
    wastage.forEach((w) => {
      const unitCost = getUnitCost(w.product_name);
      wastageLoss += unitCost * Number(w.qty || 0);
    });

    const materialExpenseTotal = pettyExpenses
      .filter((expense) => expense.expense_type === 'material')
      .reduce((sum, expense) => sum + Number(expense.amount || 0), 0);
    const pettyTotal = pettyExpenses
      .filter((expense) => expense.expense_type !== 'material')
      .reduce(
      (s, e) => s + Number(e.amount || 0),
      0
      );
    const otherExpenseTotal = otherExpenses.reduce(
      (sum, expense) => sum + Number(expense.amount || 0),
      0
    );

    const operatingExpenses = pettyTotal + materialExpenseTotal + otherExpenseTotal + wastageLoss;
    const { cogs, grossProfit, totalExpenses, netProfit } =
      calculatePurchaseProfit(revenue, purchases, operatingExpenses);
    const grossMarginPct = revenue > 0 ? (grossProfit / revenue) * 100 : 0;
    const { paymentSales, cashAvailable, remainingOpeningBalance, salesAfterExpenses } =
      calculateCashAvailable(orders, operatingExpenses, cogs, openingBalance.amount ?? 0);

    const paymentBreakdown = {};
    orders.forEach((o) => {
      const m = o.payment_method || 'Cash';
      if (!paymentBreakdown[m]) paymentBreakdown[m] = { count: 0, amount: 0 };
      paymentBreakdown[m].count += 1;
      paymentBreakdown[m].amount += Number(o.total || 0);
    });

    const orderTypeBreakdown = {
      takeaway: { count: 0, amount: 0 },
      dinein: { count: 0, amount: 0 },
    };
    orders.forEach((o) => {
      const k = o.order_type === 'dinein' ? 'dinein' : 'takeaway';
      orderTypeBreakdown[k].count += 1;
      orderTypeBreakdown[k].amount += Number(o.total || 0);
    });

    const productStats = {};
    orderItems.forEach((it) => {
      const k = it.product_name;
      if (!productStats[k]) {
        productStats[k] = { name: k, qty: 0, revenue: 0, cogs: 0, profit: 0 };
      }
      const unitCost = getUnitCost(it.product_name);
      const rev = Number(it.price) * Number(it.qty || 0);
      const cost = unitCost * Number(it.qty || 0);
      productStats[k].qty += Number(it.qty || 0);
      productStats[k].revenue += rev;
      productStats[k].cogs += cost;
      productStats[k].profit += rev - cost;
    });
    const topProducts = Object.values(productStats)
      .sort((a, b) => b.profit - a.profit)
      .slice(0, 10);

    return {
      revenue,
      subtotal,
      discount,
      cogs,
      wastageLoss,
      pettyTotal,
      materialExpenseTotal,
      otherExpenseTotal,
      operatingExpenses,
      totalExpenses,
      grossProfit,
      netProfit,
      grossMarginPct,
      cashAvailable,
      remainingOpeningBalance,
      salesAfterExpenses,
      paymentSales,
      paymentBreakdown,
      orderTypeBreakdown,
      topProducts,
      orderCount: orders.length,
      itemCount: orderItems.reduce((s, i) => s + Number(i.qty || 0), 0),
    };
  }, [orders, orderItems, wastage, pettyExpenses, otherExpenses, purchases, productCostMap, openingBalance]);

  const presetRange = (days) => {
    const to = getCurrentBusinessDate();
    setCurrentPeriod(false);
    setFromDate(addCalendarDays(to, -(days - 1)));
    setToDate(to);
  };

  const canExport = !loading && !refreshing && !exporting && lastUpdated
    && !reportLoadError && !ordersLoadError && !purchasesLoadError && !expenseLoadError
    && loadedSelection === JSON.stringify([fromDate, toDate, currentPeriod]);

  const downloadPdf = async () => {
    if (!canExport) return;
    setExportError('');
    setExporting(true);
    try {
      const { createReportPdf, reportPdfFilename } = await import('../lib/reportPdf');
      const pdf = createReportPdf({
        report, recipeCost, recipeCostError, openingBalance: openingBalance.amount,
        isFranchiseAdmin, fromDate, toDate, currentPeriod, lastUpdated,
      });
      pdf.save(reportPdfFilename(fromDate, toDate, currentPeriod));
    } catch (error) {
      setExportError(`Unable to download PDF: ${error.message || 'Unknown error'}`);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="admin-root reports-page">
      <AdminSidebar />

      <main className="admin-main">
        <header className="admin-header">
          <div>
            <span className="reports-eyebrow">Analytics / Reports</span>
            <h2>Profit & Loss Report</h2>
            <p>
              {currentPeriod ? 'Current open period' : `${fromDate} → ${toDate}`} ·{' '}
              {isFranchiseAdmin ? 'Your branch' : 'Main Branch'}
            </p>
          </div>
          <div className="reports-header-actions">
            <div className="reports-header-note">
              <span className="reports-header-note-icon" aria-hidden="true">◷</span>
              <span><strong>Business day</strong>Starts at 3 PM</span>
            </div>
            <button type="button" className="reports-refresh" onClick={() => loadData(true)} disabled={refreshing}>
              {refreshing ? 'Updating…' : 'Refresh'}
            </button>
            <button type="button" className="reports-refresh reports-pdf" onClick={downloadPdf} disabled={!canExport}>
              {exporting ? 'Creating PDF…' : 'Download PDF'}
            </button>
          </div>
        </header>

        <section className="admin-content reports-content">
        {exportError && <div className="error" role="alert">{exportError}</div>}
        <div className="reports-update-status" role="status">
          {refreshing ? 'Updating report…' : lastUpdated ? `Last updated ${lastUpdated.toLocaleTimeString()}` : 'Waiting for report data'}
          <span>Auto-refreshes every 15 seconds</span>
        </div>
        <div className="filter-bar reports-filters">
          <div className="reports-filter-heading">
            <div>
              <span className="reports-eyebrow">Refine your view</span>
              <h3>Report filters</h3>
            </div>
            <p>Business days start at 3 PM; morning belongs to the previous day.</p>
          </div>
          <div className="reports-filter-controls">
          <div className="filter-group">
            <label htmlFor="report-from">From</label>
            <input
              id="report-from"
              type="date"
              value={fromDate}
              onChange={(e) => { setCurrentPeriod(false); setFromDate(e.target.value); }}
            />
          </div>
          <div className="filter-group">
            <label htmlFor="report-to">To</label>
            <input
              id="report-to"
              type="date"
              value={toDate}
              onChange={(e) => { setCurrentPeriod(false); setToDate(e.target.value); }}
            />
          </div>
          </div>
          <div className="report-presets">
            <span className="reports-presets-label">Quick select</span>
            <button className={`filter-reset${currentPeriod ? ' is-active' : ''}`} onClick={() => {
              const date = getCurrentBusinessDate();
              setFromDate(date);
              setToDate(date);
              setCurrentPeriod(true);
            }}>
              Current open period
            </button>
            <button className="filter-reset" onClick={() => presetRange(1)}>
              Business day
            </button>
            <button className="filter-reset" onClick={() => presetRange(7)}>
              Last 7 Days
            </button>
            <button className="filter-reset" onClick={() => presetRange(30)}>
              Last 30 Days
            </button>
          </div>
        </div>

          {currentPeriod && <p className="reports-period-note">Transactions start after the branch’s latest day-end.</p>}
          {reportLoadError && <div className="error" role="alert">{reportLoadError}</div>}
          {ordersLoadError && (
            <div className="error" role="alert">{ordersLoadError}. Check the pending takeaway migration and reload the report.</div>
          )}
          {expenseLoadError && (
            <div className="error" role="alert">{expenseLoadError}. Reload the report before using the profit figures.</div>
          )}
          {purchasesLoadError && (
            <div className="error" role="alert">{purchasesLoadError}. Reload the report before using the profit figures.</div>
          )}
          {loading ? (
            <div className="admin-placeholder">
              <span>⏳</span>
              <h3>Loading report…</h3>
            </div>
          ) : !reportLoadError && !ordersLoadError && !purchasesLoadError && !expenseLoadError && (
            <>
              {!isFranchiseAdmin && openingBalance.key && (
                <OpeningBalanceForm key={openingBalance.key} periodKey={openingBalance.key} amount={openingBalance.amount}
                  onSaved={() => loadDataRef.current(false)} />
              )}
              {/* Top summary */}
              <div className="reports-section-heading">
                <div>
                  <span className="reports-eyebrow">Performance overview</span>
                  <h3>At a glance</h3>
                </div>
                <span>For the selected period</span>
              </div>
              <div className="stat-grid reports-stat-grid">
                <div className="stat-card glass-light">
                  <span className="stat-icon">💰</span>
                  <span className="stat-label">Revenue</span>
                  <span className="stat-value orange">
                    Rs. {report.revenue.toFixed(2)}
                  </span>
                  <span className="stat-sub">
                    {report.orderCount} orders · {report.itemCount} items
                  </span>
                </div>
                <div className="stat-card glass-light">
                  <span className="stat-icon">🧾</span>
                  <span className="stat-label">COGS</span>
                  <span className="stat-value">Rs. {report.cogs.toFixed(2)}</span>
                  <span className="stat-sub">{isFranchiseAdmin ? 'Branch GRN purchases' : 'Main branch and warehouse GRNs'}</span>
                </div>
                <div className="stat-card glass-light">
                  <span className="stat-icon">📈</span>
                  <span className="stat-label">Gross Profit</span>
                  <span className={`stat-value ${report.grossProfit >= 0 ? 'green' : 'red'}`}>
                    Rs. {report.grossProfit.toFixed(2)}
                  </span>
                  <span className="stat-sub">
                    {report.grossMarginPct.toFixed(1)}% margin
                  </span>
                </div>
                <div className="stat-card glass-light">
                  <span className="stat-icon">🌐</span>
                  <span className="stat-label">Online Sales</span>
                  <span className="stat-value">Rs. {report.paymentSales.online.toFixed(2)}</span>
                  <span className="stat-sub">Deducted from cash available</span>
                </div>
                <div className="stat-card glass-light">
                  <span className="stat-icon">💳</span>
                  <span className="stat-label">Card Sales</span>
                  <span className="stat-value">Rs. {report.paymentSales.card.toFixed(2)}</span>
                  <span className="stat-sub">Deducted from cash available</span>
                </div>
                <div className="stat-card glass-light">
                  <span className="stat-icon">💵</span>
                  <span className="stat-label">Cash Sales</span>
                  <span className="stat-value">Rs. {report.paymentSales.cash.toFixed(2)}</span>
                  <span className="stat-sub">Before expenses</span>
                </div>
                <div className="stat-card glass-light">
                  <span className="stat-icon">🏆</span>
                  <span className="stat-label">Estimated Cash in Drawer</span>
                  <span className={`stat-value ${report.cashAvailable >= 0 ? 'green' : 'red'}`}>
                    Rs. {report.cashAvailable.toFixed(2)}
                  </span>
                  <span className="stat-sub">{isFranchiseAdmin ? 'After expenses, COGS, card and online sales' : 'Opening balance plus sales, after deductions'}</span>
                </div>
              </div>
              <p className="reports-period-note">
                {isFranchiseAdmin ? 'This estimate excludes opening cash and other drawer movements' : 'This estimate includes the selected period’s opening balance but excludes other drawer movements'}, and treats all expenses and estimated wastage as drawer deductions. It is not a physical cash count.
                {report.paymentSales.other !== 0 && ` Sales using other payment methods (Rs. ${report.paymentSales.other.toFixed(2)}) are included in this estimate.`}
              </p>

              <div className="reports-cash-calculation panel glass-light">
                <h4>Cash in drawer calculation</h4>
                {!isFranchiseAdmin && <div><span>Opening cash balance</span><strong>Rs. {(openingBalance.amount ?? 0).toFixed(2)}</strong></div>}
                <div><span>Less: GRN purchases{!isFranchiseAdmin && ' (main branch and warehouse)'}</span><strong>− Rs. {report.cogs.toFixed(2)}</strong></div>
                <div><span>Remaining opening cash{isFranchiseAdmin && ' (opening cash excluded)'}</span><strong>Rs. {report.remainingOpeningBalance.toFixed(2)}</strong></div>
                <div><span>Total sales</span><strong>Rs. {report.revenue.toFixed(2)}</strong></div>
                <div><span>Less: expenses (including estimated wastage)</span><strong>− Rs. {report.operatingExpenses.toFixed(2)}</strong></div>
                <div><span>Drawer gross profit: sales after expenses (before GRNs)</span><strong>Rs. {report.salesAfterExpenses.toFixed(2)}</strong></div>
                <div><span>Less: card sales</span><strong>− Rs. {report.paymentSales.card.toFixed(2)}</strong></div>
                <div><span>Less: online sales</span><strong>− Rs. {report.paymentSales.online.toFixed(2)}</strong></div>
                <div className="reports-cash-total">
                  <span>Estimated cash in drawer</span>
                  <strong className={report.cashAvailable >= 0 ? 'green' : 'red'}>Rs. {report.cashAvailable.toFixed(2)}</strong>
                </div>
              </div>

              {/* Full P&L Statement */}
              <div className="panel glass-light pl-statement">
                <div className="panel-header">
                  <h4>📑 Profit & Loss Statement</h4>
                  <span className="panel-hint">
                    {currentPeriod ? 'Current open period' : `${fromDate} → ${toDate}`}
                  </span>
                </div>
                <table className="pl-table">
                  <tbody>
                    <tr className="pl-section">
                      <td>Revenue</td>
                      <td />
                    </tr>
                    <tr>
                      <td>Gross Sales (subtotal)</td>
                      <td>Rs. {report.subtotal.toFixed(2)}</td>
                    </tr>
                    <tr>
                      <td>Less: Discounts</td>
                      <td>− Rs. {report.discount.toFixed(2)}</td>
                    </tr>
                    <tr className="pl-total">
                      <td>Net Revenue</td>
                      <td>Rs. {report.revenue.toFixed(2)}</td>
                    </tr>

                    <tr className="pl-section">
                      <td>Cost of Goods Sold</td>
                      <td />
                    </tr>
                    <tr>
                      <td>GRN purchases {currentPeriod ? '(by recording time)' : '(by purchase date)'}</td>
                      <td>− Rs. {report.cogs.toFixed(2)}</td>
                    </tr>
                    <tr className="pl-total">
                      <td>Gross Profit</td>
                      <td className={report.grossProfit >= 0 ? 'green' : 'red'}>
                        Rs. {report.grossProfit.toFixed(2)}
                      </td>
                    </tr>

                    <tr className="pl-section">
                      <td>Operating Expenses</td>
                      <td />
                    </tr>
                    <tr>
                      <td>Petty Cash Expenses</td>
                      <td>− Rs. {report.pettyTotal.toFixed(2)}</td>
                    </tr>
                    <tr>
                      <td>Material Expenses</td>
                      <td>− Rs. {report.materialExpenseTotal.toFixed(2)}</td>
                    </tr>
                    <tr>
                      <td>Expenses</td>
                      <td>− Rs. {report.otherExpenseTotal.toFixed(2)}</td>
                    </tr>
                    <tr>
                      <td>Estimated Wastage Loss</td>
                      <td>− Rs. {report.wastageLoss.toFixed(2)}</td>
                    </tr>
                    <tr className="pl-total">
                      <td>Total Operating Expenses</td>
                      <td>− Rs. {report.operatingExpenses.toFixed(2)}</td>
                    </tr>
                    <tr className="pl-total">
                      <td>Total Expenses (COGS + operating expenses)</td>
                      <td>− Rs. {report.totalExpenses.toFixed(2)}</td>
                    </tr>

                    <tr className="pl-total">
                      <td>Net Profit (All Sales − Expenses)</td>
                      <td className={report.netProfit >= 0 ? 'green' : 'red'}>
                        Rs. {report.netProfit.toFixed(2)}
                      </td>
                    </tr>
                    <tr>
                      <td>Less: Card Sales</td>
                      <td>− Rs. {report.paymentSales.card.toFixed(2)}</td>
                    </tr>
                    <tr>
                      <td>Less: Online Sales</td>
                      <td>− Rs. {report.paymentSales.online.toFixed(2)}</td>
                    </tr>
                    {!isFranchiseAdmin && (
                      <tr>
                        <td>Add: Opening Cash Balance</td>
                        <td>Rs. {(openingBalance.amount ?? 0).toFixed(2)}</td>
                      </tr>
                    )}
                    <tr className="pl-final">
                      <td>Estimated Cash Available</td>
                      <td className={report.cashAvailable >= 0 ? 'green' : 'red'}>
                        Rs. {report.cashAvailable.toFixed(2)}
                      </td>
                    </tr>
                  </tbody>
                </table>
                <p className="panel-hint">
                  GRN totals include purchases for the selected period and {isFranchiseAdmin ? 'branch' : 'main branch and warehouse'}. Wastage is
                  deducted separately and may overlap with purchased stock.
                </p>
              </div>

              {/* Payment breakdown */}
              <div className="panel glass-light">
                  <div className="panel-header">
                    <h4>💳 Sales by Payment Method</h4>
              </div>
                  {Object.keys(report.paymentBreakdown).length === 0 ? (
                    <div className="empty-small">No sales</div>
                  ) : (
                    <div className="list">
                      {Object.entries(report.paymentBreakdown).map(
                        ([method, info]) => (
                          <div key={method} className="list-row">
                            <span className="list-name">{method}</span>
                            <span className="list-qty">{info.count} orders</span>
                            <span className="list-revenue">
                              Rs. {info.amount.toFixed(2)}
                            </span>
                          </div>
                        )
                      )}
                    </div>
                  )}
                </div>

              {/* Order type */}
              <div className="panel glass-light">
                <div className="panel-header">
                  <h4>🛍️ Sales by Order Type</h4>
                </div>
                <div className="two-col" style={{ marginTop: 6 }}>
                  {Object.entries(report.orderTypeBreakdown).map(([t, info]) => (
                    <div key={t} className="order-type-card glass-light">
                      <div className="order-type-icon">
                        {t === 'dinein' ? '🍽️' : '🥡'}
                      </div>
                      <div className="order-type-info">
                        <span className="order-type-name">
                          {t === 'dinein' ? 'Dine In' : 'Take Away'}
                        </span>
                        <span className="order-type-amount">
                          Rs. {info.amount.toFixed(2)}
                        </span>
                        <span className="order-type-count">
                          {info.count} orders
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Top products */}
              <div className="panel glass-light">
                <div className="panel-header">
                  <h4>🏅 Top Products by Estimated Profit</h4>
                  <span className="panel-hint">Product estimates do not add up to GRN-based COGS.</span>
                </div>
                {report.topProducts.length === 0 ? (
                  <div className="empty-small">No sales in this period</div>
                ) : (
                  <>
                  <p className="reports-scroll-hint">Swipe sideways to see the full table</p>
                  <table className="pl-table">
                    <thead>
                      <tr>
                        <th>Product</th>
                        <th>Qty</th>
                        <th>Revenue</th>
                        <th>Estimated COGS</th>
                        <th>Estimated Profit</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.topProducts.map((p) => (
                        <tr key={p.name}>
                          <td>{p.name}</td>
                          <td>{p.qty}</td>
                          <td>Rs. {p.revenue.toFixed(2)}</td>
                          <td>Rs. {p.cogs.toFixed(2)}</td>
                          <td className={p.profit >= 0 ? 'green' : 'red'}>
                            Rs. {p.profit.toFixed(2)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  </>
                )}
              </div>
              <section className="panel glass-light">
                <div className="panel-header">
                  <h4>Recipe-based COGS estimate</h4>
                </div>
                <p className="panel-hint">
                  Selected sales × current admin recipes × the latest GRN price dated on or before {toDate}.
                  {isFranchiseAdmin ? ' Prices use your branch GRNs.' : ' Prices use main-branch and warehouse GRNs.'}
                  {' '}Prices and recipes can differ from those at the time of sale. This estimate does not change the report totals or cash drawer.
                </p>
                {recipeCostError ? (
                  <div className="error" role="alert">{recipeCostError}</div>
                ) : !recipeCost ? (
                  <div className="empty-small">Recipe cost estimate unavailable.</div>
                ) : recipeCost.rows.length === 0 ? (
                  <div className="empty-small">No sales in this period.</div>
                ) : (
                  <>
                    <p className="reports-period-note">
                      {recipeCost.incomplete ? 'Incomplete estimate — priced materials only' : 'Estimated recipe COGS'}: Rs. {recipeCost.pricedTotal.toFixed(2)}
                      {recipeCost.incomplete && '. Add recipes or compatible GRN prices for the missing items; the actual total is unknown.'}
                    </p>
                    <div className="reports-recipe-cost-list">
                      {recipeCost.rows.map((product) => (
                        <article key={product.id || `unlinked:${product.name}`} className="reports-recipe-cost-product">
                          <h5>{product.name} · {product.quantity} sold</h5>
                          {!product.ingredients.length ? (
                            <p className="panel-hint">No linked product or saved admin recipe; cost unavailable.</p>
                          ) : (
                            <>
                              <div className="reports-recipe-cost-table">
                                <table className="pl-table">
                                  <thead>
                                    <tr><th>Material</th><th>Per product</th><th>Total used</th><th>GRN unit price</th><th>Estimated cost</th></tr>
                                  </thead>
                                  <tbody>
                                    {product.ingredients.map((item) => (
                                      <tr key={item.id}>
                                        <td>{item.name}</td>
                                        <td>{item.perProduct} {item.unit}</td>
                                        <td>{Number(item.quantity.toFixed(6))} {item.unit}</td>
                                        <td>
                                          {item.unitPrice === null
                                            ? item.ambiguousPrice
                                              ? 'Unavailable (conflicting prices in latest GRN)'
                                              : `Unavailable${item.purchaseUnit ? ` (GRN unit: ${item.purchaseUnit})` : ''}`
                                            : <>Rs. {Number(item.unitPrice.toFixed(6))} / {item.unit}<br /><small>{item.grnNumber || 'GRN'} · {item.purchaseDate} · {item.purchaseBranch}</small></>}
                                        </td>
                                        <td>{item.cost === null ? 'Unavailable' : `Rs. ${item.cost.toFixed(2)}`}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                              <p className="panel-hint">
                                Product total: {product.total === null ? 'Incomplete' : `Rs. ${product.total.toFixed(2)}`}
                              </p>
                            </>
                          )}
                        </article>
                      ))}
                    </div>
                  </>
                )}
              </section>
            </>
          )}
        </section>
      </main>
    </div>
  );
}