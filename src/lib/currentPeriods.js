import { getBusinessDayTimestampRange } from './businessDay.js';
import { fetchAllRows } from './fetchAllRows.js';

export async function loadCurrentPeriods(supabase, businessDate, branch) {
  const rows = await fetchAllRows(() => {
    let query = supabase.from('day_end')
      .select('id, branch_type, period_end, created_at')
      .order('created_at', { ascending: false })
      .order('id', { ascending: false });
    if (branch !== 'all') query = query.eq('branch_type', branch);
    return query;
  });
  const cutoffs = {};
  for (const row of rows) {
    const key = row.branch_type || 'main';
    const cutoff = row.period_end || row.created_at;
    if (!cutoff || Number.isNaN(Date.parse(cutoff))) throw new Error('Invalid day-end timestamp.');
    if (!cutoffs[key] || Date.parse(cutoff) > Date.parse(cutoffs[key])) cutoffs[key] = cutoff;
  }
  const fallback = getBusinessDayTimestampRange(businessDate).startIso;
  const startIso = new Date(Math.min(Date.parse(fallback), ...Object.values(cutoffs).map(Date.parse))).toISOString();
  return { cutoffs, fallback, startIso };
}

export function isInCurrentPeriod(timestamp, branch, periods) {
  const time = Date.parse(timestamp);
  if (!Number.isFinite(time)) throw new Error('A transaction is missing a valid timestamp.');
  const cutoff = periods.cutoffs[branch || 'main'];
  return cutoff ? time > Date.parse(cutoff) : time >= Date.parse(periods.fallback);
}

export function isPurchaseInCurrentPeriod(purchase, reportBranch, periods) {
  const branch = reportBranch === 'main' && purchase.branch_type === 'warehouse'
    ? 'main'
    : purchase.branch_type;
  return isInCurrentPeriod(purchase.created_at, branch, periods);
}
