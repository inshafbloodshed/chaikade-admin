import { useState, useEffect, useCallback, useMemo } from 'react';
import { supabase } from '../lib/supabase';
import AdminSidebar from '../components/AdminSidebar';

function toDateInput(d) {
  return d.toISOString().slice(0, 10);
}

export default function Dashboard() {
  const today = new Date();
  const thirtyDaysAgo = new Date(today);
  thirtyDaysAgo.setDate(today.getDate() - 30);

  const [fromDate, setFromDate] = useState(toDateInput(thirtyDaysAgo));
  const [toDate, setToDate] = useState(toDateInput(today));
  const [branchFilter, setBranchFilter] = useState('all');

  const [loading, setLoading] = useState(true);
  const [orders, setOrders] = useState([]);
  const [prevOrders, setPrevOrders] = useState([]);
  const [products, setProducts] = useState([]);
  const [wastage, setWastage] = useState([]);
  const [pettyCash, setPettyCash] = useState([]);
  const [pettyExpenses, setPettyExpenses] = useState([]);
  const [cashiers, setCashiers] = useState([]);
  const [allBranches, setAllBranches] = useState([]);
  const [warehouse, setWarehouse] = useState([]);
  const [branchStock, setBranchStock] = useState([]);
  const [debugCounts, setDebugCounts] = useState({ totalOrders: 0, inRange: 0 });

  const loadData = useCallback(async () => {
    setLoading(true);

    const fromIso = new Date(fromDate + 'T00:00:00').toISOString();
    const toIso = new Date(toDate + 'T23:59:59.999').toISOString();

    const fromMs = new Date(fromDate + 'T00:00:00').getTime();
    const toMs = new Date(toDate + 'T23:59:59.999').getTime();
    const rangeMs = toMs - fromMs;
    const prevToMs = fromMs - 1;
    const prevFromMs = prevToMs - rangeMs;
    const prevFromIso = new Date(prevFromMs).toISOString();
    const prevToIso = new Date(prevToMs).toISOString();

    const { data: allOrdersData } = await supabase
      .from('orders')
      .select('*, order_items(*)')
      .neq('status', 'cancelled')
      .order('created_at', { ascending: false });

    let ordersQ = supabase
      .from('orders')
      .select('*, order_items(*)')
      .neq('status', 'cancelled')
      .gte('created_at', fromIso)
      .lte('created_at', toIso);

    if (branchFilter !== 'all') {
      if (branchFilter === 'main') {
        ordersQ = ordersQ.or('branch_type.eq.main,branch_type.is.null');
      } else {
        ordersQ = ordersQ.eq('branch_type', branchFilter);
      }
    }

    let prevOrdersQ = supabase
      .from('orders')
      .select('*, order_items(*)')
      .neq('status', 'cancelled')
      .gte('created_at', prevFromIso)
      .lte('created_at', prevToIso);

    if (branchFilter !== 'all') {
      if (branchFilter === 'main') {
        prevOrdersQ = prevOrdersQ.or('branch_type.eq.main,branch_type.is.null');
      } else {
        prevOrdersQ = prevOrdersQ.eq('branch_type', branchFilter);
      }
    }

    const [
      { data: ordersData, error: ordersErr },
      { data: prevOrdersData },
      { data: productsData },
      { data: wastageData },
      { data: pettyCashData },
      { data: expensesData },
      { data: cashiersData },
      { data: warehouseData },
      { data: branchStockData },
    ] = await Promise.all([
      ordersQ,
      prevOrdersQ,
      supabase.from('products').select('*'),
      supabase
        .from('wastage')
        .select('*')
        .gte('created_at', fromIso)
        .lte('created_at', toIso),
      supabase.from('petty_cash').select('*'),
      supabase
        .from('petty_cash_expenses')
        .select('*')
        .gte('created_at', fromIso)
        .lte('created_at', toIso),
      supabase.from('cashiers').select('*'),
      supabase.from('warehouse_stock').select('*'),
      supabase.from('branch_stock').select('*'),
    ]);

    if (ordersErr) console.error('orders load error:', ordersErr.message);

    const normalizedOrders = (ordersData || []).map((o) => ({
      ...o,
      branch_type: o.branch_type || 'main',
    }));
    const normalizedPrev = (prevOrdersData || []).map((o) => ({
      ...o,
      branch_type: o.branch_type || 'main',
    }));

    setOrders(normalizedOrders);
    setPrevOrders(normalizedPrev);
    setProducts(productsData || []);
    setWastage(wastageData || []);
    setPettyCash(pettyCashData || []);
    setPettyExpenses(expensesData || []);
    setCashiers(cashiersData || []);
    setWarehouse(warehouseData || []);
    setBranchStock(branchStockData || []);

    setDebugCounts({
      totalOrders: (allOrdersData || []).length,
      inRange: normalizedOrders.length,
    });

    const map = new Map();
    map.set('main', 'Main Branch');

    (allOrdersData || []).forEach((o) => {
      const key = o.branch_type || 'main';
      if (key === 'main') return;
      if (!map.has(key)) map.set(key, `Franchise · ${key}`);
    });

    (cashiersData || []).forEach((c) => {
      const key = c.branch_type || 'main';
      if (key === 'main') return;
      const label = c.location || c.name || key;
      if (!map.has(key)) map.set(key, `Franchise · ${label}`);
    });

    (productsData || []).forEach((p) => {
      const key = p.branch_type || 'main';
      if (key === 'main') return;
      if (!map.has(key)) map.set(key, `Franchise · ${key}`);
    });

    (branchStockData || []).forEach((s) => {
      const key = s.branch_type || 'main';
      if (key === 'main') return;
      if (!map.has(key)) map.set(key, `Franchise · ${key}`);
    });

    setAllBranches(
      Array.from(map.entries()).map(([key, label]) => ({ key, label }))
    );

    setLoading(false);
  }, [fromDate, toDate, branchFilter]);

  useEffect(() => {
    loadData();
    const interval = setInterval(loadData, 60000);
    return () => clearInterval(interval);
  }, [loadData]);

  const branchOptions = useMemo(
    () => [{ key: 'all', label: 'All Branches' }, ...allBranches],
    [allBranches]
  );

  // ---- Stock maps ----
  const { totalStockMap, branchStockMap } = useMemo(() => {
    const whMap = {};
    (warehouse || []).forEach((w) => {
      whMap[w.product_id] = Number(w.qty || 0);
    });

    const bMap = {};
    (branchStock || []).forEach((s) => {
      if (!bMap[s.product_id]) bMap[s.product_id] = {};
      bMap[s.product_id][s.branch_type] = Number(s.qty || 0);
    });

    const totalMap = {};
    (products || []).forEach((p) => {
      const w = whMap[p.id] || 0;
      const bs = bMap[p.id] || {};
      const branchSum = Object.values(bs).reduce(
        (s, q) => s + Number(q || 0),
        0
      );
      totalMap[p.id] = w + branchSum;
    });

    return { totalStockMap: totalMap, branchStockMap: bMap };
  }, [warehouse, branchStock, products]);

  const getBranchQty = (pid, branch) => branchStockMap[pid]?.[branch] ?? 0;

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

  const getProductImage = (item) => {
    if (item?.product_id && imageById[item.product_id]) {
      return imageById[item.product_id];
    }
    if (item?.product_name) {
      return imageByName[(item.product_name || '').toLowerCase()] || null;
    }
    return null;
  };

  // ---- Low-stock helper ----
  const stockForLow = useCallback(
    (pid) => {
      const bs = branchStockMap[pid] || {};
      if (branchFilter === 'all') {
        return Object.values(bs).reduce((s, q) => s + Number(q || 0), 0);
      }
      if (branchFilter === 'main') return Number(bs.main ?? 0);
      return Number(bs[branchFilter] ?? 0);
    },
    [branchStockMap, branchFilter]
  );

  // ---- Stats ----
  const stats = useMemo(() => {
    const totalSales = orders.reduce((s, o) => s + Number(o.total || 0), 0);
    const totalOrders = orders.length;
    const totalItems = orders.reduce(
      (s, o) => s + (o.order_items || []).reduce((x, i) => x + i.qty, 0),
      0
    );
    const totalWastage = wastage.reduce((s, w) => s + Number(w.qty || 0), 0);

    const filteredProducts =
      branchFilter === 'all'
        ? products
        : products.filter((p) => (p.branch_type || 'main') === branchFilter);

    const filteredPetty =
      branchFilter === 'all'
        ? pettyCash
        : pettyCash.filter((p) => (p.branch_type || 'main') === branchFilter);

    const totalPettyCash = filteredPetty.reduce(
      (s, p) => s + Number(p.balance || 0),
      0
    );

    const lowStockCount = filteredProducts.filter((p) => {
      const q = stockForLow(p.id);
      return q <= (p.min_qty ?? 0);
    }).length;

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
      totalPettyCash,
      lowStockCount,
      prevSales,
      pct,
    };
  }, [
    orders,
    wastage,
    pettyCash,
    products,
    branchFilter,
    prevOrders,
    stockForLow,
  ]);

  // ---- Branch stats ----
  const branchStats = useMemo(() => {
    const keys =
      branchFilter === 'all'
        ? allBranches.map((b) => b.key)
        : [branchFilter];

    return keys.map((key) => {
      const label = allBranches.find((b) => b.key === key)?.label || key;

      const bOrders = orders.filter((o) => o.branch_type === key);
      const bPrevOrders = prevOrders.filter((o) => o.branch_type === key);
      const bProducts = products.filter(
        (p) => (p.branch_type || 'main') === key
      );
      const bWastage = wastage.filter((w) => (w.branch_type || 'main') === key);
      const bPetty = pettyCash.find((p) => (p.branch_type || 'main') === key);
      const bExpenses = pettyExpenses.filter(
        (e) => (e.branch_type || 'main') === key
      );

      const sales = bOrders.reduce((s, o) => s + Number(o.total || 0), 0);
      const prevSales = bPrevOrders.reduce(
        (s, o) => s + Number(o.total || 0),
        0
      );
      const pct =
        prevSales === 0
          ? sales > 0
            ? 100
            : 0
          : ((sales - prevSales) / prevSales) * 100;

      const lowStock = bProducts.filter((p) => {
        const q = getBranchQty(p.id, key);
        return q <= (p.min_qty ?? 0);
      }).length;

      return {
        key,
        label,
        sales,
        prevSales,
        pct,
        orderCount: bOrders.length,
        itemsSold: bOrders.reduce(
          (s, o) => s + (o.order_items || []).reduce((x, i) => x + i.qty, 0),
          0
        ),
        wastageQty: bWastage.reduce((s, w) => s + Number(w.qty || 0), 0),
        lowStock,
        cashBalance: Number(bPetty?.balance || 0),
        expenses: bExpenses.reduce((s, e) => s + Number(e.amount || 0), 0),
      };
    });
  }, [
    orders,
    prevOrders,
    products,
    wastage,
    pettyCash,
    pettyExpenses,
    branchFilter,
    allBranches,
    branchStockMap,
  ]);

  // ---- Top products (with image_url) ----
  const topProducts = useMemo(() => {
    const map = {};
    orders.forEach((o) => {
      (o.order_items || []).forEach((item) => {
        const k = item.product_name;
        if (!map[k]) {
          map[k] = {
            name: k,
            qty: 0,
            revenue: 0,
            image_url: getProductImage(item),
          };
        }
        map[k].qty += item.qty;
        map[k].revenue += Number(item.price) * item.qty;
      });
    });
    return Object.values(map)
      .sort((a, b) => b.qty - a.qty)
      .slice(0, 5);
  }, [orders, imageById, imageByName]);

  // ---- Low stock products ----
  const lowStockProducts = useMemo(() => {
    return products
      .filter((p) => {
        const branchOk =
          branchFilter === 'all' || (p.branch_type || 'main') === branchFilter;
        const q = stockForLow(p.id);
        return q <= (p.min_qty ?? 0) && branchOk;
      })
      .sort((a, b) => stockForLow(a.id) - stockForLow(b.id));
  }, [products, branchFilter, stockForLow]);

  const recentOrders = useMemo(() => {
    return [...orders]
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .slice(0, 6);
  }, [orders]);

  const pctColor = (pct) =>
    pct > 0 ? 'pct-up' : pct < 0 ? 'pct-down' : 'pct-flat';

  return (
    <div className="admin-root">
      <AdminSidebar />

      <main className="admin-main">
        <header className="admin-header">
          <div>
            <h2>Dashboard</h2>
            <p>Live sales, stock & branch performance</p>
          </div>
        </header>

        <div className="filter-bar">
          <div className="filter-group">
            <label>From</label>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
            />
          </div>
          <div className="filter-group">
            <label>To</label>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
            />
          </div>
          <div className="filter-group">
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
          </div>
          <button
            className="filter-reset"
            onClick={() => {
              setFromDate(toDateInput(thirtyDaysAgo));
              setToDate(toDateInput(today));
              setBranchFilter('all');
            }}
          >
            Reset
          </button>
        </div>

        <div className="debug-bar">
          Total orders in DB: <strong>{debugCounts.totalOrders}</strong> · In
          selected range: <strong>{debugCounts.inRange}</strong>
        </div>

        <section className="admin-content">
          {loading ? (
            <div className="admin-placeholder">
              <span>⏳</span>
              <h3>Loading dashboard…</h3>
            </div>
          ) : (
            <>
              <div className="stat-grid">
                <div className="stat-card glass-light">
                  <span className="stat-icon">💰</span>
                  <span className="stat-label">Total Sales</span>
                  <span className="stat-value orange">
                    Rs.{' '}
                    {stats.totalSales.toLocaleString(undefined, {
                      minimumFractionDigits: 2,
                    })}
                  </span>
                  <span className={`pct-badge ${pctColor(stats.pct)}`}>
                    {stats.pct >= 0 ? '▲' : '▼'}{' '}
                    {Math.abs(stats.pct).toFixed(1)}% vs prev
                  </span>
                </div>
                <div className="stat-card glass-light">
                  <span className="stat-icon">🧾</span>
                  <span className="stat-label">Orders</span>
                  <span className="stat-value">{stats.totalOrders}</span>
                </div>
                <div className="stat-card glass-light">
                  <span className="stat-icon">📦</span>
                  <span className="stat-label">Items Sold</span>
                  <span className="stat-value">{stats.totalItems}</span>
                </div>
                <div className="stat-card glass-light">
                  <span className="stat-icon">🗑️</span>
                  <span className="stat-label">Wastage</span>
                  <span className="stat-value red">{stats.totalWastage}</span>
                </div>
                <div className="stat-card glass-light">
                  <span className="stat-icon">💵</span>
                  <span className="stat-label">Petty Cash</span>
                  <span className="stat-value orange">
                    Rs.{' '}
                    {stats.totalPettyCash.toLocaleString(undefined, {
                      minimumFractionDigits: 2,
                    })}
                  </span>
                </div>
                <div className="stat-card glass-light">
                  <span className="stat-icon">⚠️</span>
                  <span className="stat-label">Low Stock</span>
                  <span className="stat-value red">
                    {stats.lowStockCount} items
                  </span>
                </div>
              </div>

              <div className="section-title">
                <h3>
                  {branchFilter === 'all'
                    ? 'Branch Performance'
                    : `${
                        branchOptions.find((b) => b.key === branchFilter)
                          ?.label
                      } Performance`}
                </h3>
              </div>
              <div className="branch-grid">
                {branchStats.map((b) => (
                  <div key={b.key} className="branch-card glass-light">
                    <div className="branch-header">
                      <h4>{b.label}</h4>
                      <span className="branch-badge">
                        {b.orderCount} orders
                      </span>
                    </div>
                    <div className="branch-sales">
                      Rs.{' '}
                      {b.sales.toLocaleString(undefined, {
                        minimumFractionDigits: 2,
                      })}
                    </div>
                    <div className="branch-compare">
                      <span className={`pct-badge ${pctColor(b.pct)}`}>
                        {b.pct >= 0 ? '▲' : '▼'}{' '}
                        {Math.abs(b.pct).toFixed(1)}%
                      </span>
                      <span className="prev-sales">
                        Prev: Rs. {b.prevSales.toFixed(0)}
                      </span>
                    </div>
                    <div className="branch-row">
                      <span>Items sold</span>
                      <strong>{b.itemsSold}</strong>
                    </div>
                    <div className="branch-row">
                      <span>Wastage</span>
                      <strong className={b.wastageQty > 0 ? 'red-text' : ''}>
                        {b.wastageQty}
                      </strong>
                    </div>
                    <div className="branch-row">
                      <span>Petty Cash</span>
                      <strong>Rs. {b.cashBalance.toFixed(0)}</strong>
                    </div>
                    <div className="branch-row">
                      <span>Expenses</span>
                      <strong>Rs. {b.expenses.toFixed(0)}</strong>
                    </div>
                    <div className="branch-row">
                      <span>Low stock</span>
                      <strong className={b.lowStock > 0 ? 'red-text' : ''}>
                        {b.lowStock}
                      </strong>
                    </div>
                  </div>
                ))}
              </div>

              <div className="two-col">
                {/* Top Selling Products — WITH IMAGES */}
                <div className="panel glass-light">
                  <div className="panel-header">
                    <h4>🔥 Top Selling Products</h4>
                  </div>
                  {topProducts.length === 0 ? (
                    <div className="empty-small">No sales in this period</div>
                  ) : (
                    <div className="list">
                      {topProducts.map((p, idx) => (
                        <div key={p.name} className="list-row with-img">
                          <span className="list-rank">{idx + 1}</span>
                          <div className="list-product">
                            <div className="list-thumb">
                              {p.image_url ? (
                                <img src={p.image_url} alt={p.name} />
                              ) : (
                                <span className="list-thumb-fallback">🍽️</span>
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
                    <h4>⚠️ Low Stock Alerts</h4>
                  </div>
                  {lowStockProducts.length === 0 ? (
                    <div className="empty-small">All products well stocked</div>
                  ) : (
                    <div className="list">
                      {lowStockProducts.map((p) => {
                        const q = stockForLow(p.id);
                        const wh =
                          warehouse.find((w) => w.product_id === p.id)?.qty ??
                          0;
                        return (
                          <div key={p.id} className="list-row low with-img">
                            <div className="list-product">
                              <div className="list-thumb low">
                                {p.image_url ? (
                                  <img src={p.image_url} alt={p.name} />
                                ) : (
                                  <span className="list-thumb-fallback">🍽️</span>
                                )}
                              </div>
                              <div className="list-product-meta">
                                <span className="list-name">{p.name}</span>
                                <span className="list-branch">
                                  {p.branch_type || 'main'}
                                </span>
                              </div>
                            </div>
                            <span className="list-qty red-text">
                              {q} / min {p.min_qty}
                            </span>
                            <span className="list-branch">WH {wh}</span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              <div className="section-title">
                <h3>Recent Orders</h3>
              </div>
              <div className="orders-table glass-light">
                {recentOrders.length === 0 ? (
                  <div className="empty-small">No orders in this period</div>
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
                                    <span>🍽️</span>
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
                              {o.order_type === 'dinein'
                                ? `🍽️ Table ${o.table_number || '-'}`
                                : '🥡 Take Away'}
                            </span>
                            <span className="order-id">
                              #{String(o.id).slice(0, 6)}
                            </span>
                            <span className="order-branch">
                              {o.branch_type || 'main'}
                            </span>
                          </div>
                        </div>
                        <div className="order-row-right">
                          <span className="order-status">
                            {o.status === 'active'
                              ? '⏳ Active'
                              : '✅ Completed'}
                          </span>
                          <span className="order-total">
                            Rs. {Number(o.total).toFixed(2)}
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </>
          )}
        </section>
      </main>
    </div>
  );
}