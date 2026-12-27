export function getReportOpeningBalanceKey(fromDate, toDate, periods) {
  if (!periods) return `range:${fromDate}:${toDate}`;
  const cutoff = periods.cutoffs.main;
  return `open:${cutoff ? 'day-end' : 'business-day'}:${new Date(cutoff || periods.fallback).toISOString()}`;
}
