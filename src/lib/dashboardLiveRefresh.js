const DASHBOARD_TABLES = [
  'orders',
  'day_end',
  'purchases',
  'purchase_items',
  'petty_cash_expenses',
  'other_expenses',
  'royalty_dues',
  'royalty_payments',
  'order_items',
  'wastage',
  'petty_cash',
  'products',
  'warehouse_stock',
  'branch_stock',
  'franchise_branches',
  'product_recipes',
  'admin_product_recipes',
];

let nextChannelId = 0;

export function startDashboardLiveRefresh(supabase, refresh, options = {}) {
  let stopped = false;
  let running = false;
  let queued = false;
  let debounceTimer;

  const run = async () => {
    if (stopped) return;
    if (running) {
      queued = true;
      return;
    }
    running = true;
    try {
      await refresh();
    } catch (error) {
      console.error('Unable to refresh dashboard:', error);
    } finally {
      running = false;
      if (queued && !stopped) {
        queued = false;
        schedule();
      }
    }
  };

  const schedule = () => {
    if (stopped || debounceTimer) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      run();
    }, 250);
  };

  let channel = supabase.channel(`dashboard-live-${++nextChannelId}`);
  for (const table of options.tables || DASHBOARD_TABLES) {
    for (const event of options.events || ['INSERT', 'UPDATE']) {
      channel = channel.on('postgres_changes', { event, schema: 'public', table }, schedule);
    }
  }
  channel.subscribe();

  const interval = setInterval(run, 15000);
  const refreshOnVisible = () => {
    if (document.visibilityState === 'visible') schedule();
  };
  document.addEventListener('visibilitychange', refreshOnVisible);
  run();

  return () => {
    stopped = true;
    clearInterval(interval);
    clearTimeout(debounceTimer);
    document.removeEventListener('visibilitychange', refreshOnVisible);
    void supabase.removeChannel(channel);
  };
}
