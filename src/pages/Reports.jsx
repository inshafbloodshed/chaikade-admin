import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import AdminSidebar from '../components/AdminSidebar';
import { getProfile } from '../lib/auth';
import { fetchAllRows } from '../lib/fetchAllRows';
import { calculatePurchaseProfit } from '../lib/purchaseProfit';
import { isInCurrentPeriod, loadCurrentPeriods } from '../lib/currentPeriods';
import { startDashboardLiveRefresh } from '../lib/dashboardLiveRefresh';
import {
  addCalendarDays,
  getBusinessDayTimestampRange,
  getCurrentBusinessDate,
  isWithinBusinessDayRange,
} from '../lib/businessDay';

const DEFAULT_ROYALTY_RATE = 5; // percent fallback

export default function Reports() {
  const navigate = useNavigate();
  const initialBusinessDate = getCurrentBusinessDate();
  const [fromDate, setFromDate] = useState(initialBusinessDate);
  const [toDate, setToDate] = useState(initialBusinessDate);
  const [currentPeriod, setCurrentPeriod] = useState(true);
  const [branchFilter, setBranchFilter] = useState('all');
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [expenseLoadError, setExpenseLoadError] = useState('');
  const [ordersLoadError, setOrdersLoadError] = useState('');
  const [purchasesLoadError, setPurchasesLoadError] = useState('');
  const [reportLoadError, setReportLoadError] = useState('');
  const loadRequestRef = useRef(0);

  const [orders, setOrders] = useState([]);
  const [orderItems, setOrderItems] = useState([]);
  const [purchases, setPurchases] = useState([]);
  const [purchaseItems, setPurchaseItems] = useState([]);
  const [pettyExpenses, setPettyExpenses] = useState([]);
  const [otherExpenses, setOtherExpenses] = useState([]);
  const [wastage, setWastage] = useState([]);
  const [products, setProducts] = useState([]);
  const [cashiers, setCashiers] = useState([]);
  const [allBranches, setAllBranches] = useState([]);

  // Royalty state
  const [royaltyPayments, setRoyaltyPayments] = useState([]);
  const [royalDues, setRoyalDues] = useState([]);
  const [franchiseList, setFranchiseList] = useState([]);

  const [showRoyaltyModal, setShowRoyaltyModal] = useState(false);
  const [royaltyForm, setRoyaltyForm] = useState({
    branch_type: '',
    amount: '',
    payment_date: initialBusinessDate,
    period_from: addCalendarDays(initialBusinessDate, -30),
    period_to: initialBusinessDate,
    payment_method: 'Cash',
    reference: '',
    notes: '',
  });
  const [royaltySaving, setRoyaltySaving] = useState(false);
  const [royaltyError, setRoyaltyError] = useState('');

  // ---- Load ----
  const loadData = useCallback(async (showLoader = true) => {
    if (showLoader) setLoading(true);
    const requestId = ++loadRequestRef.current;
    try {
    if (!fromDate || !toDate || fromDate > toDate) throw new Error('Choose a valid business-date range.');
    const currentProfile = await getProfile(true);
    if (requestId !== loadRequestRef.current) return;
    setProfile(currentProfile);
    const scopedBranch =
      currentProfile?.role === 'franchise_admin'
        ? currentProfile.branch
        : branchFilter;

    const { startIso: rangeStartIso, endExclusiveIso: toIso } =
      getBusinessDayTimestampRange(fromDate, toDate);
    const periods = currentPeriod
      ? await loadCurrentPeriods(supabase, getCurrentBusinessDate(), scopedBranch)
      : null;
    const fromIso = periods?.startIso || rangeStartIso;

    const createOrdersQuery = () => {
      let query = supabase
        .from('orders')
        .select('*, order_items(*)')
        .neq('status', 'cancelled')
        .or(`and(pending_takeaway.eq.false,created_at.gte.${fromIso},created_at.lt.${toIso}),and(pending_takeaway.eq.true,status.eq.completed,updated_at.gte.${fromIso},updated_at.lt.${toIso})`)
        .order('id', { ascending: true });
      if (scopedBranch === 'main') {
        query = query.or('branch_type.eq.main,branch_type.is.null');
      } else if (scopedBranch !== 'all') {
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
      if (scopedBranch !== 'all') {
        query = query.eq('branch_type', scopedBranch);
      }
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
        query = query.or('branch_type.eq.main,branch_type.is.null');
      } else if (scopedBranch !== 'all') {
        query = query.eq('branch_type', scopedBranch);
      }
      return query;
    };
    let royaltyQ = supabase
      .from('royalty_payments')
      .select('*')
      .order('payment_date', { ascending: false })
      .order('id', { ascending: true });
    let royalDuesQ = supabase
      .from('royalty_dues')
      .select('*')
      .order('day_date', { ascending: true })
      .order('id', { ascending: true });
    if (!periods) {
      royaltyQ = royaltyQ.gte('payment_date', fromDate).lte('payment_date', toDate);
      royalDuesQ = royalDuesQ.gte('day_date', fromDate).lte('day_date', toDate);
    }

    if (scopedBranch !== 'all') {
      if (scopedBranch === 'main') {
        pettyQ = pettyQ.or('branch_type.eq.main,branch_type.is.null');
        wastageQ = wastageQ.or('branch_type.eq.main,branch_type.is.null');
        // Royalty only for franchise — main doesn't have dues
        royalDuesQ = royalDuesQ.eq('branch_type', 'main'); // returns none
        royaltyQ = royaltyQ.eq('branch_type', 'main');
      } else {
        pettyQ = pettyQ.eq('branch_type', scopedBranch);
        wastageQ = wastageQ.eq('branch_type', scopedBranch);
        royaltyQ = royaltyQ.eq('branch_type', scopedBranch);
        royalDuesQ = royalDuesQ.eq('branch_type', scopedBranch);
      }
    }

    let cashiersQuery = supabase.from('cashiers').select('*');
    let franchisesQuery = supabase
      .from('franchise_branches')
      .select('*')
      .order('display_name');
    if (currentProfile?.role === 'franchise_admin') {
      cashiersQuery = cashiersQuery.eq('branch_type', scopedBranch);
      franchisesQuery = franchisesQuery.eq('branch_key', scopedBranch);
    }

    const [
      { data: ordersData, error: ordersError },
      { data: pettyData, error: pettyError },
      { data: wastageData, error: wastageError },
      { data: otherExpensesData, error: otherExpensesError },
      { data: purchasesData, error: purchasesError },
      { data: productsData },
      { data: cashiersData },
      { data: royaltyData, error: royaltyError },
      { data: royalDuesData, error: royaltyDuesError },
      { data: franchiseData },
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
      supabase.from('products').select('*'),
      cashiersQuery,
      fetchAllRows(() => royaltyQ).then(
        (data) => ({ data, error: null }),
        (error) => ({ data: null, error })
      ),
      fetchAllRows(() => royalDuesQ).then(
        (data) => ({ data, error: null }),
        (error) => ({ data: null, error })
      ),
      franchisesQuery,
    ]);
    if (requestId !== loadRequestRef.current) return;
    if (pettyError || wastageError || royaltyError || royaltyDuesError) {
      throw pettyError || wastageError || royaltyError || royaltyDuesError;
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
      !periods || isInCurrentPeriod(purchase.created_at, purchase.branch_type, periods)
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
    setProducts(productsData || []);
    setCashiers(cashiersData || []);
    setRoyaltyPayments(royaltyData || []);
    setRoyalDues(royalDuesData || []);
    setFranchiseList(franchiseData || []);

    // Branches for filter
    const map = new Map([['main', 'Main Branch']]);
    (franchiseData || []).forEach((f) => {
      if (!map.has(f.branch_key)) map.set(f.branch_key, f.display_name);
    });
    (cashiersData || []).forEach((c) => {
      const k = c.branch_type || 'main';
      if (k === 'main') return;
      if (!map.has(k)) map.set(k, `Franchise · ${c.location || c.name || k}`);
    });
    businessOrders.forEach((o) => {
      const k = o.branch_type || 'main';
      if (k === 'main') return;
      if (!map.has(k)) map.set(k, `Franchise · ${k}`);
    });
    (royaltyData || []).forEach((r) => {
      const k = r.branch_type || 'main';
      if (k === 'main') return;
      if (!map.has(k)) map.set(k, `Franchise · ${k}`);
    });

    setAllBranches(
      Array.from(map.entries()).map(([key, label]) => ({ key, label }))
    );

    } catch (error) {
      if (requestId === loadRequestRef.current) setReportLoadError(`Unable to load report: ${error.message}`);
    } finally {
      if (requestId === loadRequestRef.current) setLoading(false);
    }
  }, [fromDate, toDate, branchFilter, currentPeriod]);

  useEffect(() => {
    setLoading(true);
    const stop = startDashboardLiveRefresh(supabase, () => loadData(false));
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

  const branchOptions = useMemo(
    () => [{ key: 'all', label: 'All Branches' }, ...allBranches],
    [allBranches]
  );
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
    const netMarginPct = revenue > 0 ? (netProfit / revenue) * 100 : 0;

    const paymentBreakdown = {};
    orders.forEach((o) => {
      const m = o.payment_method || 'Cash';
      if (!paymentBreakdown[m]) paymentBreakdown[m] = { count: 0, amount: 0 };
      paymentBreakdown[m].count += 1;
      paymentBreakdown[m].amount += Number(o.total || 0);
    });

    const branchBreakdown = {};
    orders.forEach((o) => {
      const k = o.branch_type || 'main';
      if (!branchBreakdown[k]) branchBreakdown[k] = { count: 0, amount: 0 };
      branchBreakdown[k].count += 1;
      branchBreakdown[k].amount += Number(o.total || 0);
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
      netMarginPct,
      paymentBreakdown,
      branchBreakdown,
      orderTypeBreakdown,
      topProducts,
      orderCount: orders.length,
      itemCount: orderItems.reduce((s, i) => s + Number(i.qty || 0), 0),
    };
  }, [orders, orderItems, wastage, pettyExpenses, otherExpenses, purchases, productCostMap]);

  // ---- Royalty summary (uses royalty_dues — auto-created on Day End) ----
  const royaltySummary = useMemo(() => {
    // Include every franchise that has dues or payments in the range
    const keysSet = new Set();
    royalDues.forEach((d) => keysSet.add(d.branch_type));
    royaltyPayments.forEach((p) => keysSet.add(p.branch_type));

    const franchiseKeys =
      branchFilter !== 'all' && branchFilter !== 'main'
        ? [branchFilter]
        : Array.from(keysSet).filter((k) => k !== 'main');

    return franchiseKeys.map((branch) => {
      const branchDues = royalDues.filter((d) => d.branch_type === branch);
      const branchSales = branchDues.reduce(
        (s, d) => s + Number(d.total_sales || 0),
        0
      );
      const royaltyDue = branchDues.reduce(
        (s, d) => s + Number(d.royalty_amount || 0),
        0
      );
      const paidRows = royaltyPayments.filter(
        (p) => p.branch_type === branch && p.status !== 'pending' && p.status !== 'rejected'
      );
      const totalPaid = paidRows.reduce(
        (s, p) => s + Number(p.amount || 0),
        0
      );
      const outstanding = royaltyDue - totalPaid;

      const franchise = franchiseList.find((f) => f.branch_key === branch);
      const displayName = franchise?.display_name || branch;
      const rate = franchise?.royalty_rate ?? DEFAULT_ROYALTY_RATE;

      return {
        branch,
        displayName,
        rate,
        sales: branchSales,
        royaltyDue,
        totalPaid,
        outstanding,
        dues: branchDues,
        payments: paidRows,
      };
    });
  }, [royalDues, royaltyPayments, branchFilter, franchiseList]);

  const presetRange = (days) => {
    const to = getCurrentBusinessDate();
    setCurrentPeriod(false);
    setFromDate(addCalendarDays(to, -(days - 1)));
    setToDate(to);
  };

  const openRoyaltyModal = (branch) => {
    setRoyaltyForm({
      branch_type: branch,
      amount: '',
      payment_date: getCurrentBusinessDate(),
      period_from: fromDate,
      period_to: toDate,
      payment_method: 'Cash',
      reference: '',
      notes: '',
    });
    setRoyaltyError('');
    setShowRoyaltyModal(true);
  };

  const handleRoyaltySubmit = async (e) => {
    e.preventDefault();
    setRoyaltyError('');
    const amt = Number(royaltyForm.amount);
    if (!amt || amt <= 0) return setRoyaltyError('Enter a valid amount');

    setRoyaltySaving(true);
    try {
      // 1) Insert payment row
      const { error: err } = await supabase.from('royalty_payments').insert({
        branch_type: royaltyForm.branch_type,
        amount: amt,
        payment_date: royaltyForm.payment_date,
        period_from: royaltyForm.period_from,
        period_to: royaltyForm.period_to,
        payment_method: royaltyForm.payment_method,
        reference: royaltyForm.reference.trim(),
        notes: royaltyForm.notes.trim(),
      });
      if (err) throw err;

      // 2) FIFO settle oldest pending dues up to the payment amount
      const pendingDues = royalDues
        .filter(
          (d) =>
            d.branch_type === royaltyForm.branch_type &&
            d.status === 'pending' &&
            d.day_date >= royaltyForm.period_from &&
            d.day_date <= royaltyForm.period_to
        )
        .sort((a, b) => new Date(a.day_date) - new Date(b.day_date));

      let remaining = amt;
      for (const d of pendingDues) {
        if (remaining <= 0) break;
        const dueAmt = Number(d.royalty_amount || 0);
        if (remaining >= dueAmt) {
          await supabase
            .from('royalty_dues')
            .update({ status: 'paid', paid_at: new Date().toISOString() })
            .eq('id', d.id);
          remaining -= dueAmt;
        }
      }

      setShowRoyaltyModal(false);
      await loadData();
    } catch (err) {
      setRoyaltyError('Failed: ' + err.message);
    } finally {
      setRoyaltySaving(false);
    }
  };

  // Display name lookup helper for royalty history
  const franchiseDisplay = (key) => {
    const f = franchiseList.find((x) => x.branch_key === key);
    return f?.display_name || key;
  };

  return (
    <div className="admin-root">
      <AdminSidebar />

      <main className="admin-main">
        <header className="admin-header">
          <div>
            <h2>Profit & Loss Report</h2>
            <p>
              {currentPeriod ? 'Current open period' : `${fromDate} → ${toDate}`} ·{' '}
              {isFranchiseAdmin
                ? franchiseDisplay(profile.branch)
                : branchFilter === 'all'
                ? 'All Branches'
                : branchFilter}
              {' · Business date starts at 3 PM; morning belongs to the previous day'}
            </p>
          </div>
        </header>

        {/* Filters */}
        <div className="filter-bar">
          <div className="filter-group">
            <label>From</label>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => { setCurrentPeriod(false); setFromDate(e.target.value); }}
            />
          </div>
          <div className="filter-group">
            <label>To</label>
            <input
              type="date"
              value={toDate}
              onChange={(e) => { setCurrentPeriod(false); setToDate(e.target.value); }}
            />
          </div>
          {!isFranchiseAdmin && <div className="filter-group">
            <label>Branch</label>
            <select
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}
            >
              {branchOptions.map((b) => (
                <option key={b.key} value={b.key}>
                  {b.label}
                </option>
              ))}
            </select>
          </div>}
          <div className="report-presets">
            <button className="filter-reset" onClick={() => {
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
              This Month
            </button>
          </div>
        </div>

        <section className="admin-content">
          {currentPeriod && <p>Transactions start after each branch’s latest day-end. Royalty history remains visible.</p>}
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
              {/* Top summary */}
              <div className="stat-grid" style={{ gridTemplateColumns: 'repeat(4, 1fr)' }}>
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
                  <span className="stat-sub">GRN purchases in selected period</span>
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
                  <span className="stat-icon">🏆</span>
                  <span className="stat-label">Net Profit</span>
                  <span className={`stat-value ${report.netProfit >= 0 ? 'green' : 'red'}`}>
                    Rs. {report.netProfit.toFixed(2)}
                  </span>
                  <span className="stat-sub">
                    {report.netMarginPct.toFixed(1)}% margin
                  </span>
                </div>
              </div>

              <div className="pl-equation panel glass-light">
                <div>
                  <span>Total sales</span>
                  <strong>Rs. {report.revenue.toFixed(2)}</strong>
                </div>
                <b>−</b>
                <div>
                  <span>Total expenses</span>
                  <strong>Rs. {report.totalExpenses.toFixed(2)}</strong>
                </div>
                <b>=</b>
                <div>
                  <span>Profit</span>
                  <strong className={report.netProfit >= 0 ? 'green' : 'red'}>
                    Rs. {report.netProfit.toFixed(2)}
                  </strong>
                </div>
              </div>

              {/* Full P&L Statement */}
              <div className="panel glass-light pl-statement">
                <div className="panel-header">
                  <h4>📑 Profit & Loss Statement</h4>
                  <span className="panel-hint">
                    {fromDate} → {toDate}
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
                      <td>GRN purchases (by purchase date)</td>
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

                    <tr className="pl-final">
                      <td>Net Profit (Sales − Expenses)</td>
                      <td className={report.netProfit >= 0 ? 'green' : 'red'}>
                        Rs. {report.netProfit.toFixed(2)}
                      </td>
                    </tr>
                  </tbody>
                </table>
                <p className="panel-hint">
                  GRN totals include purchases in the selected date and branch filters. All Branches
                  also includes warehouse purchases. Wastage is deducted separately and may overlap
                  with purchased stock.
                </p>
              </div>

              {/* ====== ROYALTY SECTION ====== */}
              <div className="section-title">
                <h3>👑 Franchise Royalty</h3>
              </div>

              {royaltySummary.length === 0 ? (
                <div className="empty-small">
                  No franchise dues or payments in this period
                </div>
              ) : (
                <div className="royalty-grid">
                  {royaltySummary.map((r) => (
                    <div key={r.branch} className="royalty-card glass-light">
                      <div className="royalty-header">
                        <div>
                          <h4>{r.displayName}</h4>
                          <code
                            style={{
                              fontSize: 10,
                              color: '#9a7a5a',
                              background: 'rgba(255,255,255,0.6)',
                              padding: '2px 6px',
                              borderRadius: 6,
                              fontWeight: 600,
                            }}
                          >
                            {r.branch}
                          </code>
                        </div>
                        {!isFranchiseAdmin && <button
                          className="admin-refresh-btn"
                          onClick={() => openRoyaltyModal(r.branch)}
                        >
                          💵 Record Payment
                        </button>}
                      </div>
                      <div className="royalty-row">
                        <span>Sales ({fromDate} → {toDate})</span>
                        <strong>Rs. {r.sales.toFixed(2)}</strong>
                      </div>
                      <div className="royalty-row due">
                        <span>Royalty Due ({r.rate}%)</span>
                        <strong>Rs. {r.royaltyDue.toFixed(2)}</strong>
                      </div>
                      <div className="royalty-row paid">
                        <span>Total Paid</span>
                        <strong>Rs. {r.totalPaid.toFixed(2)}</strong>
                      </div>
                      <div
                        className={`royalty-row outstanding ${
                          r.outstanding > 0 ? 'due-out' : 'settled'
                        }`}
                      >
                        <span>Outstanding</span>
                        <strong>Rs. {r.outstanding.toFixed(2)}</strong>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Royalty dues detail (auto-created from Day Ends) */}
              {royalDues.length > 0 && (
                <div className="panel glass-light">
                  <div className="panel-header">
                    <h4>📋 Royalty Dues Detail</h4>
                    <span className="panel-hint">
                      Auto-created on franchise Day End
                    </span>
                  </div>
                  <table className="pl-table">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Franchise</th>
                        <th>Sales</th>
                        <th>Rate</th>
                        <th>Royalty</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {royalDues.map((d) => (
                        <tr key={d.id}>
                          <td>{d.day_date}</td>
                          <td>{franchiseDisplay(d.branch_type)}</td>
                          <td>Rs. {Number(d.total_sales).toFixed(2)}</td>
                          <td>{d.royalty_rate}%</td>
                          <td>Rs. {Number(d.royalty_amount).toFixed(2)}</td>
                          <td>
                            {d.status === 'paid' ? (
                              <span className="verify-ok">✓ Paid</span>
                            ) : (
                              <span className="verify-bad">Pending</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Royalty payments history */}
              <div className="panel glass-light">
                <div className="panel-header">
                  <h4>💳 Royalty Payment History</h4>
                </div>
                {royaltyPayments.length === 0 ? (
                  <div className="empty-small">
                    No royalty payments recorded
                  </div>
                ) : (
                  <table className="pl-table">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Franchise</th>
                        <th>Period</th>
                        <th>Method</th>
                        <th>Reference</th>
                        <th>Amount</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {royaltyPayments.map((r) => (
                        <tr key={r.id}>
                          <td>{r.payment_date}</td>
                          <td>{franchiseDisplay(r.branch_type)}</td>
                          <td>
                            {r.period_from || '—'} → {r.period_to || '—'}
                          </td>
                          <td>{r.payment_method}</td>
                          <td>{r.reference || '—'}</td>
                          <td>Rs. {Number(r.amount).toFixed(2)}</td>
                          <td>{r.status || 'approved'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              {/* Payment + Branch breakdown */}
              <div className="two-col">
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

                <div className="panel glass-light">
                  <div className="panel-header">
                    <h4>🏪 Sales by Branch</h4>
                  </div>
                  {Object.keys(report.branchBreakdown).length === 0 ? (
                    <div className="empty-small">No sales</div>
                  ) : (
                    <div className="list">
                      {Object.entries(report.branchBreakdown).map(
                        ([branch, info]) => (
                          <div key={branch} className="list-row">
                            <span className="list-name">
                              {branch === 'main'
                                ? 'Main Branch'
                                : franchiseDisplay(branch)}
                            </span>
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
                )}
              </div>
            </>
          )}
        </section>
      </main>

      {/* Royalty modal */}
      {showRoyaltyModal && !isFranchiseAdmin && (
        <div
          className="modal-backdrop"
          onClick={() => setShowRoyaltyModal(false)}
        >
          <div
            className="modal-card glass"
            onClick={(e) => e.stopPropagation()}
          >
            <h3>💵 Record Royalty Payment</h3>
            <p className="modal-sub">
              Franchise · {franchiseDisplay(royaltyForm.branch_type)}
            </p>
            <form className="modal-form" onSubmit={handleRoyaltySubmit}>
              <div className="grn-field">
                <label>Amount (Rs.)</label>
                <input
                  type="number"
                  min="1"
                  step="0.01"
                  value={royaltyForm.amount}
                  onChange={(e) =>
                    setRoyaltyForm({ ...royaltyForm, amount: e.target.value })
                  }
                  required
                />
              </div>
              <div className="grn-field">
                <label>Payment Date</label>
                <input
                  type="date"
                  value={royaltyForm.payment_date}
                  onChange={(e) =>
                    setRoyaltyForm({
                      ...royaltyForm,
                      payment_date: e.target.value,
                    })
                  }
                  required
                />
              </div>
              <div className="grn-field">
                <label>Period From</label>
                <input
                  type="date"
                  value={royaltyForm.period_from}
                  onChange={(e) =>
                    setRoyaltyForm({
                      ...royaltyForm,
                      period_from: e.target.value,
                    })
                  }
                />
              </div>
              <div className="grn-field">
                <label>Period To</label>
                <input
                  type="date"
                  value={royaltyForm.period_to}
                  onChange={(e) =>
                    setRoyaltyForm({
                      ...royaltyForm,
                      period_to: e.target.value,
                    })
                  }
                />
              </div>
              <div className="grn-field">
                <label>Payment Method</label>
                <select
                  value={royaltyForm.payment_method}
                  onChange={(e) =>
                    setRoyaltyForm({
                      ...royaltyForm,
                      payment_method: e.target.value,
                    })
                  }
                >
                  <option>Cash</option>
                  <option>Bank Transfer</option>
                  <option>Online</option>
                  <option>Cheque</option>
                </select>
              </div>
              <div className="grn-field">
                <label>Reference (optional)</label>
                <input
                  value={royaltyForm.reference}
                  onChange={(e) =>
                    setRoyaltyForm({ ...royaltyForm, reference: e.target.value })
                  }
                  placeholder="Bank ref / cheque no"
                />
              </div>
              <div className="grn-field">
                <label>Notes (optional)</label>
                <input
                  value={royaltyForm.notes}
                  onChange={(e) =>
                    setRoyaltyForm({ ...royaltyForm, notes: e.target.value })
                  }
                />
              </div>
              {royaltyError && <p className="error">{royaltyError}</p>}
              <div className="grn-form-actions">
                <button
                  type="button"
                  className="filter-reset"
                  onClick={() => setShowRoyaltyModal(false)}
                  disabled={royaltySaving}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="admin-refresh-btn"
                  disabled={royaltySaving}
                >
                  {royaltySaving ? 'Saving…' : '💾 Save Payment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}