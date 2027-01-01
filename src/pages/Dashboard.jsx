import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { supabase } from '../lib/supabase';
import AdminSidebar from '../components/AdminSidebar';
import { getProfile } from '../lib/auth';
import { recipeAvailability, combinedRecipesForBranch } from '../lib/recipeStock';
import { fetchAllRows } from '../lib/fetchAllRows';
import { startDashboardLiveRefresh } from '../lib/dashboardLiveRefresh';
import { isInCurrentPeriod, loadCurrentPeriods } from '../lib/currentPeriods';
import {
  addCalendarDays,
  getBusinessDayTimestampRange,
  getCurrentBusinessDate,
  isWithinBusinessDayRange,
} from '../lib/businessDay';

function scopeToBranch(query, branch) {
  if (branch === 'all') return query;
  return branch === 'main'
    ? query.or('branch_type.eq.main,branch_type.is.null')
    : query.eq('branch_type', branch);
}

function scopeOrdersToBranch(query, branch, start, end) {
  const createdRange = `and(created_at.gte.${start},created_at.lt.${end})`;
  const updatedRange = `and(updated_at.gte.${start},updated_at.lt.${end})`;
  if (branch === 'main') {
    return query.or([
      `and(branch_type.eq.main,created_at.gte.${start},created_at.lt.${end})`,
      `and(branch_type.eq.main,updated_at.gte.${start},updated_at.lt.${end})`,
      `and(branch_type.is.null,created_at.gte.${start},created_at.lt.${end})`,
      `and(branch_type.is.null,updated_at.gte.${start},updated_at.lt.${end})`,
    ].join(','));
  }
  if (branch !== 'all') query = query.eq('branch_type', branch);
  return query.or(`${createdRange},${updatedRange}`);
}

function billTimestamp(order) {
  return order.updated_at || order.created_at;
}

function isWithinRange(order, fromDate, toDate) {
  return isWithinBusinessDayRange(billTimestamp(order), fromDate, toDate);
}

const dashboardIconShapes = {
  money: <><circle cx="12" cy="12" r="9" /><path d="M16 8.5c-.7-.7-1.7-1-3-1-1.7 0-3 .8-3 2s1.1 1.8 3 2.2 3 1 3 2.3-1.3 2.2-3.2 2.2c-1.4 0-2.6-.4-3.4-1.2M12.5 5.5v13" /></>,
  receipt: <><path d="M5 3.5h14v17l-2.8-1.8-2.7 1.8-2.7-1.8L8 20.5l-3 1z" /><path d="M8.5 8h7M8.5 12h7M8.5 16h3.5" /></>,
  package: <><path d="m12 3 9 5-9 5-9-5 9-5Z" /><path d="M3 8v9l9 5 9-5V8M12 13v9M7.5 5.5l9 5" /></>,
  trash: <><path d="M4 7h16M10 11v6M14 11v6M5.5 7l1 14h11l1-14M9 7V4h6v3" /></>,
  wallet: <><path d="M4 6.5h15a2 2 0 0 1 2 2V19H5a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h13v3" /><path d="M21 11h-5a2 2 0 0 0 0 4h5M16 13h.01" /></>,
  alert: <><path d="m10.3 4.2-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-2.8l-8-14a2 2 0 0 0-3.4 0Z" /><path d="M12 9v4M12 17h.01" /></>,
  refresh: <><path d="M20 7v5h-5" /><path d="M4.9 9A8 8 0 0 1 19 6l1 6M4 17v-5h5" /><path d="M19.1 15A8 8 0 0 1 5 18l-1-6" /></>,
  loader: <><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1" /></>,
  trend: <><path d="m3 17 6-6 4 4 8-8" /><path d="M15 7h6v6" /></>,
  utensils: <><path d="M7 3v7M4 3v4a3 3 0 0 0 6 0V3M7 10v11M16 3v18M16 3c3 2 4 5 4 8h-4" /></>,
  bag: <><path d="M5 8h14l1 13H4L5 8Z" /><path d="M9 8V6a3 3 0 0 1 6 0v2" /></>,
  check: <><circle cx="12" cy="12" r="9" /><path d="m8 12 2.5 2.5L16 9" /></>,
};

function DashboardIcon({ name, size = 18, className = '' }) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
    >
      {dashboardIconShapes[name]}
    </svg>
  );
}

export default function Dashboard() {
  const [todayInput, setTodayInput] = useState(() => getCurrentBusinessDate());
  const [fromDate, setFromDate] = useState(todayInput);
  const [toDate, setToDate] = useState(todayInput);
  const [followBusinessDay, setFollowBusinessDay] = useState(true);
  const [branchFilter, setBranchFilter] = useState('all');
  const [profile, setProfile] = useState(null);

  const [loading, setLoading] = useState(true);
  const [showAllBills, setShowAllBills] = useState(false);
  const [dashboardError, setDashboardError] = useState('');
  const [orders, setOrders] = useState([]);
  const [prevOrders, setPrevOrders] = useState([]);
  const [products, setProducts] = useState([]);
  const [wastage, setWastage] = useState([]);
  const [pettyExpenses, setPettyExpenses] = useState([]);
  const [allBranches, setAllBranches] = useState([]);
  const [warehouse, setWarehouse] = useState([]);
  const [branchStock, setBranchStock] = useState([]);
  const [recipeRows, setRecipeRows] = useState([]);
  const loadRequestRef = useRef(0);
  const businessDateRef = useRef(todayInput);

  const loadData = useCallback(async (showLoader = true) => {
    if (showLoader) setLoading(true);
    const requestId = ++loadRequestRef.current;
    try {
      if (!fromDate || !toDate || fromDate > toDate) {
        throw new Error('Choose a valid date range. The start date must be on or before the end date.');
      }

      const currentProfile = await getProfile(true);
      if (requestId !== loadRequestRef.current) return;
      setProfile(currentProfile);
      const scopedBranch = currentProfile?.role === 'franchise_admin'
        ? currentProfile.branch
        : branchFilter;

      const { startIso: rangeStartIso, endExclusiveIso: toExclusiveIso } =
        getBusinessDayTimestampRange(fromDate, toDate);
      const periods = followBusinessDay
        ? await loadCurrentPeriods(supabase, getCurrentBusinessDate(), scopedBranch)
        : null;
      const fromIso = periods?.startIso || rangeStartIso;

      const rangeDays = Math.round(
        (Date.UTC(
          Number(toDate.slice(0, 4)),
          Number(toDate.slice(5, 7)) - 1,
          Number(toDate.slice(8, 10))
        ) - Date.UTC(
          Number(fromDate.slice(0, 4)),
          Number(fromDate.slice(5, 7)) - 1,
          Number(fromDate.slice(8, 10))
        )) / 86400000
      ) + 1;
      const previousEnd = addCalendarDays(fromDate, -1);
      const previousStart = addCalendarDays(previousEnd, -(rangeDays - 1));
      const {
        startIso: previousStartIso,
        endExclusiveIso: previousEndIso,
      } = getBusinessDayTimestampRange(previousStart, previousEnd);

      const createOrdersQuery = (start, end) => scopeOrdersToBranch(
        supabase
          .from('orders')
          .select('*, order_items(*)')
          .eq('status', 'completed')
          .order('created_at', { ascending: false })
          .order('id', { ascending: true }),
        scopedBranch,
        start,
        end
      );
      const createWastageQuery = () => scopeToBranch(
        supabase
          .from('wastage')
          .select('*')
          .gte('created_at', fromIso)
          .lt('created_at', toExclusiveIso)
          .order('created_at', { ascending: true })
          .order('id', { ascending: true }),
        scopedBranch
      );
      const createPettyExpensesQuery = () => scopeToBranch(
        supabase.from('petty_cash_expenses')
          .select('id, branch_type, amount, created_at')
          .eq('expense_type', 'petty_cash')
          .gte('created_at', fromIso)
          .lt('created_at', toExclusiveIso)
          .order('id', { ascending: true }),
        scopedBranch
      );
      const createBranchStockQuery = () => scopeToBranch(
        supabase
          .from('branch_stock')
          .select('*')
          .order('branch_type', { ascending: true })
          .order('product_id', { ascending: true }),
        scopedBranch
      );
      const createBranchesQuery = () => {
        let query = supabase
          .from('franchise_branches')
          .select('branch_key, display_name, location, active')
          .order('display_name', { ascending: true });
        if (currentProfile?.role === 'franchise_admin') {
          query = query.eq('branch_key', scopedBranch);
        }
        return query;
      };

      const [
        ordersData,
        prevOrdersData,
        productsData,
        wastageData,
        pettyExpensesData,
        warehouseData,
        branchStockData,
        branchData,
        recipeData,
        adminRecipeData,
      ] = await Promise.all([
        fetchAllRows(() => createOrdersQuery(fromIso, toExclusiveIso)),
        fetchAllRows(() => createOrdersQuery(previousStartIso, previousEndIso)),
        fetchAllRows(() => supabase.from('products').select('*').order('id', { ascending: true })),
        fetchAllRows(createWastageQuery),
        fetchAllRows(createPettyExpensesQuery),
        currentProfile?.role === 'franchise_admin'
          ? Promise.resolve([])
          : fetchAllRows(() => supabase.from('warehouse_stock').select('*').order('product_id', { ascending: true })),
        fetchAllRows(createBranchStockQuery),
        fetchAllRows(createBranchesQuery),
        fetchAllRows(() => supabase.from('product_recipes').select('*').order('id', { ascending: true })),
        fetchAllRows(() => supabase.from('admin_product_recipes').select('*').order('id', { ascending: true })),
      ]);

      if (requestId !== loadRequestRef.current) return;
      setDashboardError('');
      setOrders(ordersData.filter((order) => periods
        ? isInCurrentPeriod(billTimestamp(order), order.branch_type, periods)
        : isWithinRange(order, fromDate, toDate)).map((order) => ({
        ...order,
        branch_type: order.branch_type || 'main',
      })));
      setPrevOrders(prevOrdersData.filter((order) => isWithinRange(order, previousStart, previousEnd)).map((order) => ({
        ...order,
        branch_type: order.branch_type || 'main',
      })));
      setProducts(productsData);
      setWastage(wastageData.filter((item) => periods
        ? isInCurrentPeriod(item.created_at, item.branch_type, periods)
        : isWithinBusinessDayRange(item.created_at, fromDate, toDate)));
      setPettyExpenses(pettyExpensesData.filter((expense) => periods
        ? isInCurrentPeriod(expense.created_at, expense.branch_type, periods)
        : isWithinBusinessDayRange(expense.created_at, fromDate, toDate)));
      setWarehouse(warehouseData);
      setBranchStock(branchStockData);
      setRecipeRows([
        ...recipeData.map((row) => ({ ...row, source: 'cashier' })),
        ...adminRecipeData.map((row) => ({ ...row, source: 'admin' })),
      ]);

      const branchOptionsData = [{ key: 'main', label: 'Main Branch' }];
      (branchData || []).forEach((branch) => {
        if (!branch.branch_key || branch.branch_key === 'main') return;
        const label = [
          branch.display_name || branch.branch_key,
          branch.location && branch.location !== branch.display_name ? branch.location : '',
          branch.active === false ? 'Inactive' : '',
        ].filter(Boolean).join(' · ');
        branchOptionsData.push({ key: branch.branch_key, label });
      });
      setAllBranches(branchOptionsData);
    } catch (loadError) {
      if (requestId === loadRequestRef.current) {
        setDashboardError(`Unable to load dashboard data: ${loadError.message}`);
      }
    } finally {
      if (requestId === loadRequestRef.current) setLoading(false);
    }
  }, [fromDate, toDate, branchFilter, followBusinessDay]);

  useEffect(() => {
    const stop = startDashboardLiveRefresh(supabase, () => loadData(false));
    return () => {
      stop();
      loadRequestRef.current += 1;
    };
  }, [loadData]);

  useEffect(() => {
    const syncBusinessDate = () => {
      const currentDate = getCurrentBusinessDate();
      if (currentDate === businessDateRef.current) return;
      businessDateRef.current = currentDate;
      setTodayInput(currentDate);
      if (followBusinessDay) {
        setLoading(true);
        setFromDate(currentDate);
        setToDate(currentDate);
      }
    };
    const interval = setInterval(syncBusinessDate, 15000);
    document.addEventListener('visibilitychange', syncBusinessDate);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', syncBusinessDate);
    };
  }, [followBusinessDay]);

  const branchOptions = useMemo(
    () => [{ key: 'all', label: 'All Branches' }, ...allBranches],
    [allBranches]
  );

  const branchStockMap = useMemo(() => {
    const bMap = {};
    (branchStock || []).forEach((s) => {
      if (!bMap[s.product_id]) bMap[s.product_id] = {};
      bMap[s.product_id][s.branch_type || 'main'] = Number(s.qty || 0);
    });
    return bMap;
  }, [branchStock]);
  const activeBranch = profile?.role === 'franchise_admin'
    ? profile.branch
    : branchFilter;
  const recipeMaps = useMemo(() => {
    const branches = new Set(['main', ...allBranches.map((branch) => branch.key), ...branchStock.map((row) => row.branch_type || 'main')]);
    return Object.fromEntries([...branches].map((branch) => [branch, combinedRecipesForBranch(recipeRows, branch)]));
  }, [allBranches, branchStock, recipeRows]);

  // ---- Images by product name + id ----
  const imageByName = useMemo(() => {
    const m = {};
    (products || []).forEach((p) => {
      if (p.name && p.image_url) m[p.name.toLowerCase()] = p.image_url;
    });
    return m;
  }, [products]);

  const imageById = useMemo(() => {
    const m = {};
    (products || []).forEach((p) => {
      if (p.id && p.image_url) m[p.id] = p.image_url;
    });
    return m;
  }, [products]);

  const getProductImage = useCallback((item) => {
    if (item?.product_id && imageById[item.product_id]) {
      return imageById[item.product_id];
    }
    if (item?.product_name) {
      return imageByName[(item.product_name || '').toLowerCase()] || null;
    }
    return null;
  }, [imageById, imageByName]);

  // ---- Low-stock helper ----
  const stockForBranch = useCallback((pid, branch) => {
    const product = products.find((entry) => entry.id === pid);
    if (!product?.is_raw) {
      const rawStock = Object.fromEntries(products.filter((entry) => entry.is_raw).map((entry) => [
        String(entry.id), Number(branchStockMap[entry.id]?.[branch] ?? 0),
      ]));
      const derived = recipeAvailability(recipeMaps[branch]?.[String(pid)], rawStock);
      if (derived !== null) return derived;
    }
    const branchQty = branchStockMap[pid]?.[branch];
    if (branchQty !== undefined) return branchQty;
    if (branch === 'main' && !product?.is_raw) {
      return (product?.branch_type || 'main') === 'main'
        ? Number(product?.qty || 0)
        : 0;
    }
    return 0;
  }, [branchStockMap, products, recipeMaps]);

  const lowStockEntries = useMemo(() => {
    const entries = [];
    products.forEach((product) => {
      const minimum = Number(product.min_qty || 0);
      if (activeBranch !== 'all') {
        const branch = activeBranch;
        const branchExists = (product.branch_type || 'main') === branch
          || branchStockMap[product.id]?.[branch] !== undefined
          || Boolean(recipeMaps[branch]?.[String(product.id)]?.length);
        const qty = stockForBranch(product.id, branch);
        if (branchExists && qty <= minimum) entries.push({ product, branch, qty });
        return;
      }

      const branches = new Set(Object.keys(branchStockMap[product.id] || {}));
      branches.add(product.branch_type || 'main');
      Object.keys(recipeMaps).forEach((branch) => {
        if (recipeMaps[branch]?.[String(product.id)]?.length) branches.add(branch);
      });
      branches.forEach((branch) => {
        const qty = stockForBranch(product.id, branch);
        if (qty <= minimum) entries.push({ product, branch, qty });
      });
    });
    return entries.sort((a, b) => a.qty - b.qty);
  }, [products, activeBranch, branchStockMap, stockForBranch, recipeMaps]);

  // ---- Stats ----
  const stats = useMemo(() => {
    const totalSales = orders.reduce((s, o) => s + Number(o.total || 0), 0);
    const totalOrders = orders.length;
    const totalItems = orders.reduce(
      (s, o) => s + (o.order_items || []).reduce((x, i) => x + Number(i.qty || 0), 0),
      0
    );
    const totalWastage = wastage.reduce((s, w) => s + Number(w.qty || 0), 0);

    const filteredPetty =
      activeBranch === 'all'
        ? pettyExpenses
        : pettyExpenses.filter((p) => (p.branch_type || 'main') === activeBranch);

    const totalPettyExpenses = filteredPetty.reduce(
      (s, p) => s + Number(p.amount || 0),
      0
    );

    const lowStockCount = lowStockEntries.length;

    const prevSales = prevOrders.reduce(
      (s, o) => s + Number(o.total || 0),
      0
    );
    const pct =
      prevSales === 0
        ? totalSales > 0
          ? 100
          : 0
        : ((totalSales - prevSales) / prevSales) * 100;

    return {
      totalSales,
      totalOrders,
      totalItems,
      totalWastage,
      totalPettyExpenses,
      lowStockCount,
      prevSales,
      pct,
    };
  }, [
    orders,
    wastage,
    pettyExpenses,
    activeBranch,
    prevOrders,
    lowStockEntries,
  ]);

  // ---- Top products (with image_url) ----
  const topProducts = useMemo(() => {
    const map = {};
    orders.forEach((o) => {
      (o.order_items || []).forEach((item) => {
        const k = item.product_id || item.product_name;
        if (!k) return;
        if (!map[k]) {
          map[k] = {
            id: k,
            name: item.product_name || 'Unknown product',
            qty: 0,
            revenue: 0,
            image_url: getProductImage(item),
          };
        }
        map[k].qty += Number(item.qty || 0);
        map[k].revenue += Number(item.price || 0) * Number(item.qty || 0);
      });
    });
    return Object.values(map)
      .sort((a, b) => b.qty - a.qty)
      .slice(0, 5);
  }, [orders, getProductImage]);

  const recentOrders = useMemo(() => {
    return [...orders]
      .sort((a, b) => new Date(billTimestamp(b)) - new Date(billTimestamp(a)))
      .slice(0, showAllBills ? orders.length : 20);
  }, [orders, showAllBills]);

  const pctColor = (pct) =>
    pct > 0 ? 'pct-up' : pct < 0 ? 'pct-down' : 'pct-flat';

  return (
    <div className="admin-root">
      <AdminSidebar />

      <main className="admin-main dashboard-main">
        <header className="admin-header dashboard-header">
          <div>
            <h2>{profile?.role === 'franchise_admin' ? 'Franchise Dashboard' : 'Dashboard'}</h2>
            <p>
              {profile?.role === 'franchise_admin'
                ? 'Live sales, stock, bills and petty cash for your franchise'
                : 'Live sales, stock, bills and petty cash across your branches'}
              {' · Business date starts at 3 PM (3 AM–3 PM belongs to the previous day)'}
            </p>
          </div>
          <button className="dashboard-refresh" onClick={loadData} disabled={loading}>
            <DashboardIcon name={loading ? 'loader' : 'refresh'} className={loading ? 'dashboard-spin' : ''} />
            {loading ? 'Updating…' : 'Refresh'}
          </button>
        </header>

        <div className="filter-bar dashboard-filters">
          <div className="filter-group">
            <label htmlFor="dashboard-from-date">From business date</label>
            <input
              id="dashboard-from-date"
              type="date"
              value={fromDate}
              onChange={(e) => {
                setLoading(true);
                setShowAllBills(false);
                setFollowBusinessDay(false);
                setFromDate(e.target.value);
              }}
            />
          </div>
          <div className="filter-group">
            <label htmlFor="dashboard-to-date">To business date</label>
            <input
              id="dashboard-to-date"
              type="date"
              value={toDate}
              onChange={(e) => {
                setLoading(true);
                setShowAllBills(false);
                setFollowBusinessDay(false);
                setToDate(e.target.value);
              }}
            />
          </div>
          {profile?.role !== 'franchise_admin' && <div className="filter-group">
            <label htmlFor="dashboard-branch">Branch</label>
            <select
              id="dashboard-branch"
              value={branchFilter}
              onChange={(e) => {
                setLoading(true);
                setShowAllBills(false);
                setBranchFilter(e.target.value);
              }}
            >
              {branchOptions.map((b) => (
                <option key={b.key} value={b.key}>
                  {b.label}
                </option>
              ))}
            </select>
          </div>}
          <button
            className="filter-reset"
            onClick={() => {
              const currentDate = getCurrentBusinessDate();
              setShowAllBills(false);
              setFollowBusinessDay(true);
              setTodayInput(currentDate);
              businessDateRef.current = currentDate;
              if (followBusinessDay && fromDate === currentDate && toDate === currentDate) {
                loadData();
                return;
              }
              setLoading(true);
              setFromDate(currentDate);
              setToDate(currentDate);
            }}
          >
            Current open period
          </button>
        </div>
        {followBusinessDay && <p>Showing transactions after each branch’s latest day-end. Stock is retained.</p>}

        <section className="admin-content dashboard-content">
          {loading ? (
            <div className="admin-placeholder">
              <DashboardIcon name="loader" size={28} className="dashboard-spin" />
              <h3>Loading dashboard…</h3>
            </div>
          ) : dashboardError ? (
            <div className="dashboard-error">
              <span><DashboardIcon name="alert" /></span>
              <h3>Dashboard data unavailable</h3>
              <p>{dashboardError}</p>
              <button onClick={loadData}>Try again</button>
            </div>
          ) : (
            <>
              <div className="dashboard-selected-scope">
                <span>Completed bills</span>
                <strong>
                  {branchOptions.find((option) => option.key === activeBranch)?.label || 'All Branches'}
                </strong>
                <span>{fromDate === toDate ? fromDate : `${fromDate} to ${toDate}`} · 3 PM–3 AM</span>
              </div>

              <div className="stat-grid">
                <div className="stat-card glass-light">
                  <span className="stat-icon"><DashboardIcon name="money" /></span>
                  <span className="stat-label">Total Sales</span>
                  <span className="stat-value orange">
                    Rs.{' '}
                    {stats.totalSales.toLocaleString(undefined, {
                      minimumFractionDigits: 2,
                    })}
                  </span>
                  <span className={`pct-badge ${pctColor(stats.pct)}`}>
                    {stats.pct >= 0 ? '+' : '−'}
                    {Math.abs(stats.pct).toFixed(1)}% vs prev
                  </span>
                </div>
                <div className="stat-card glass-light">
                  <span className="stat-icon"><DashboardIcon name="receipt" /></span>
                  <span className="stat-label">Orders</span>
                  <span className="stat-value">{stats.totalOrders}</span>
                </div>
                <div className="stat-card glass-light">
                  <span className="stat-icon"><DashboardIcon name="package" /></span>
                  <span className="stat-label">Items Sold</span>
                  <span className="stat-value">{stats.totalItems}</span>
                </div>
                <div className="stat-card glass-light">
                  <span className="stat-icon"><DashboardIcon name="trash" /></span>
                  <span className="stat-label">Wastage</span>
                  <span className="stat-value red">{stats.totalWastage}</span>
                </div>
                <div className="stat-card glass-light">
                  <span className="stat-icon"><DashboardIcon name="wallet" /></span>
                  <span className="stat-label">Petty Cash Expenses</span>
                  <span className="stat-value orange">
                    Rs.{' '}
                    {stats.totalPettyExpenses.toLocaleString(undefined, {
                      minimumFractionDigits: 2,
                    })}
                  </span>
                  <span className="stat-sub">Deducted from sales in reports</span>
                </div>
                <div className="stat-card glass-light">
                  <span className="stat-icon"><DashboardIcon name="alert" /></span>
                  <span className="stat-label">Low Stock Alerts</span>
                  <span className="stat-value red">
                    {stats.lowStockCount}
                  </span>
                  <span className="stat-sub">At or below reorder level</span>
                </div>
              </div>

              <div className="two-col">
                {/* Top Selling Products — WITH IMAGES */}
                <div className="panel glass-light">
                  <div className="panel-header">
                    <h4><DashboardIcon name="trend" /> Top Selling Products</h4>
                  </div>
                  {topProducts.length === 0 ? (
                    <div className="empty-small">No sales in this period</div>
                  ) : (
                    <div className="list">
                      {topProducts.map((p, idx) => (
                        <div key={p.id} className="list-row with-img">
                          <span className="list-rank">{idx + 1}</span>
                          <div className="list-product">
                            <div className="list-thumb">
                              {p.image_url ? (
                                <img src={p.image_url} alt={p.name} />
                              ) : (
                                <span className="list-thumb-fallback"><DashboardIcon name="package" /></span>
                              )}
                            </div>
                            <span className="list-name">{p.name}</span>
                          </div>
                          <span className="list-qty">{p.qty} sold</span>
                          <span className="list-revenue">
                            Rs. {p.revenue.toFixed(0)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Low Stock Alerts — WITH IMAGES */}
                <div className="panel glass-light">
                  <div className="panel-header">
                    <h4><DashboardIcon name="alert" /> Low Stock Alerts</h4>
                  </div>
                  {lowStockEntries.length === 0 ? (
                    <div className="empty-small">All products well stocked</div>
                  ) : (
                    <div className="list">
                      {lowStockEntries.map(({ product: p, branch, qty: q }) => {
                        const wh =
                          warehouse.find((w) => w.product_id === p.id)?.qty ??
                          0;
                        return (
                          <div key={`${p.id}-${branch}`} className="list-row low with-img">
                            <div className="list-product">
                              <div className="list-thumb low">
                                {p.image_url ? (
                                  <img src={p.image_url} alt={p.name} />
                                ) : (
                                  <span className="list-thumb-fallback"><DashboardIcon name="package" /></span>
                                )}
                              </div>
                              <div className="list-product-meta">
                                <span className="list-name">{p.name}</span>
                                <span className="list-branch">
                                  {branchOptions.find((option) => option.key === branch)?.label || branch}
                                </span>
                              </div>
                            </div>
                            <span className="list-qty red-text">
                              {recipeMaps[branch]?.[String(p.id)]?.some((rule) => rule.conflict)
                                ? 'Recipe conflict: remove the duplicate material'
                                : `${q} remaining · min ${p.min_qty ?? 0}`}
                            </span>
                            {profile?.role !== 'franchise_admin' && (
                              <span className="list-branch">Warehouse {wh}</span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              <section className="billing-history-section">
                <div className="section-title billing-history-title">
                  <div className="billing-history-heading">
                    <h3><DashboardIcon name="receipt" /> Billing History</h3>
                    <span>
                      {fromDate === toDate ? fromDate : `${fromDate} to ${toDate}`} · 3 PM–3 AM
                      {' · '}
                      {branchOptions.find((option) => option.key === activeBranch)?.label || 'All Branches'}
                    </span>
                  </div>
                  <div className="billing-history-controls">
                    <span>Showing {recentOrders.length} of {orders.length} bills</span>
                    {orders.length > 20 && (
                      <button
                        type="button"
                        onClick={() => setShowAllBills((showingAll) => !showingAll)}
                      >
                        {showAllBills ? 'Show latest 20' : `View all ${orders.length}`}
                      </button>
                    )}
                  </div>
                </div>
                <div className="orders-table glass-light">
                  {recentOrders.length === 0 ? (
                    <div className="billing-history-empty">
                      <DashboardIcon name="receipt" size={24} />
                      <strong>No completed bills in this date range</strong>
                      <span>Expand the date range above to find older bills. Dine-in bills are listed by completion time.</span>
                    </div>
                  ) : (
                    recentOrders.map((o) => {
                      const items = o.order_items || [];
                      const thumbs = items.slice(0, 3);
                      return (
                        <div key={o.id} className="order-row with-thumbs">
                          <div className="order-row-left">
                            <div className="order-thumbs">
                              {thumbs.map((it, idx) => {
                                const img = getProductImage(it);
                                return (
                                  <div key={idx} className="order-thumb">
                                    {img ? (
                                      <img src={img} alt={it.product_name} />
                                    ) : (
                                      <DashboardIcon name="package" />
                                    )}
                                  </div>
                                );
                              })}
                              {items.length > 3 && (
                                <div className="order-thumb more">
                                  +{items.length - 3}
                                </div>
                              )}
                            </div>
                            <div className="order-meta">
                              <span className="order-type-badge">
                                <DashboardIcon name={o.order_type === 'dinein' ? 'utensils' : 'bag'} />
                                {o.order_type === 'dinein'
                                  ? `Table ${o.table_number || '-'}`
                                  : 'Take Away'}
                              </span>
                              <span className="order-id">
                                #{String(o.id).slice(0, 6)}
                              </span>
                              <span className="order-branch">
                                {branchOptions.find((option) => option.key === (o.branch_type || 'main'))?.label || o.branch_type || 'Main Branch'}
                              </span>
                              <span className="order-branch">
                                {new Date(billTimestamp(o)).toLocaleString()}
                              </span>
                              <span className="order-branch">
                                {o.payment_method || 'Cash'}
                              </span>
                            </div>
                          </div>
                          <div className="order-row-right">
                            <span className="order-status"><DashboardIcon name="check" /> Completed</span>
                            <span className="order-total">
                              Rs. {Number(o.total || 0).toFixed(2)}
                            </span>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </section>

            </>
          )}
        </section>
      </main>
    </div>
  );
}