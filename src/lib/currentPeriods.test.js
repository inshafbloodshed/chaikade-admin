import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getBusinessDate, getBusinessDayTimestampRange, isWithinBusinessDayRange } from './businessDay.js';
import { isInCurrentPeriod, isPurchaseInCurrentPeriod, loadCurrentPeriods } from './currentPeriods.js';

test('business dates include overnight and morning transactions until 3 PM Colombo time', () => {
  assert.equal(getBusinessDate('2026-12-27T09:29:59Z'), '2026-12-26');
  assert.equal(getBusinessDate('2026-12-27T09:30:00Z'), '2026-12-27');
  assert.equal(getBusinessDate('2026-12-26T21:30:00Z'), '2026-12-26');
  assert.equal(isWithinBusinessDayRange('2026-12-27T04:30:00Z', '2026-12-26', '2026-12-26'), true);
  assert.deepEqual(getBusinessDayTimestampRange('2026-12-26'), {
    startIso: '2026-12-26T09:30:00.000Z',
    endExclusiveIso: '2026-12-27T09:30:00.000Z',
  });
});

test('each branch uses its own latest day-end, including fallback for branches without one', async () => {
  const rows = [
    { branch_type: 'main', period_end: '2026-12-25T18:00:00Z', created_at: '2026-12-25T18:00:01Z' },
    { branch_type: 'north', period_end: '2026-12-26T19:00:00Z', created_at: '2026-12-26T19:00:01Z' },
    { branch_type: 'main', period_end: '2026-12-26T20:00:00Z', created_at: '2026-12-26T20:00:01Z' },
  ];
  const query = { select: () => query, order: () => query, range: async () => ({ data: rows, error: null }) };
  const periods = await loadCurrentPeriods({ from: () => query }, '2026-12-26', 'all');
  assert.equal(periods.startIso, '2026-12-26T09:30:00.000Z');
  assert.equal(isInCurrentPeriod('2026-12-26T19:30:00Z', 'main', periods), false);
  assert.equal(isInCurrentPeriod('2026-12-26T19:30:00Z', 'north', periods), true);
  assert.equal(isInCurrentPeriod('2026-12-26T20:00:00Z', 'main', periods), false);
  assert.equal(isInCurrentPeriod('2026-12-26T09:30:00Z', 'other', periods), true);
  assert.throws(() => isInCurrentPeriod(null, 'main', periods), /timestamp/);
});

test('warehouse GRNs use the main drawer day-end cutoff', () => {
  const periods = {
    fallback: '2026-12-26T09:30:00Z',
    cutoffs: { main: '2026-12-26T20:00:00Z', north: '2026-12-26T19:00:00Z' },
  };
  assert.equal(isPurchaseInCurrentPeriod({ branch_type: 'warehouse', created_at: '2026-12-26T19:30:00Z' }, 'main', periods), false);
  assert.equal(isPurchaseInCurrentPeriod({ branch_type: 'warehouse', created_at: '2026-12-26T20:00:00Z' }, 'main', periods), false);
  assert.equal(isPurchaseInCurrentPeriod({ branch_type: 'warehouse', created_at: '2026-12-26T20:00:01Z' }, 'main', periods), true);
  assert.equal(isPurchaseInCurrentPeriod({ branch_type: 'north', created_at: '2026-12-26T19:30:00Z' }, 'north', periods), true);
  assert.equal(isPurchaseInCurrentPeriod({ branch_type: 'warehouse', created_at: '2026-12-26T09:30:00Z' }, 'main', { ...periods, cutoffs: {} }), true);
});
