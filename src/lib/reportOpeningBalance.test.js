import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getReportOpeningBalanceKey } from './reportOpeningBalance.js';

test('date ranges have independent keys, including single business days', () => {
  assert.equal(getReportOpeningBalanceKey('2026-12-01', '2026-12-07', null), 'range:2026-12-01:2026-12-07');
  assert.notEqual(getReportOpeningBalanceKey('2026-12-01', '2026-12-07', null), getReportOpeningBalanceKey('2026-12-01', '2026-12-01', null));
});

test('open periods use the day-end cutoff or business-day fallback', () => {
  const fallback = '2026-12-01T09:30:00.000Z';
  const periods = { cutoffs: { main: '2026-12-01T15:00:00+05:30' }, fallback };
  assert.equal(getReportOpeningBalanceKey('', '', periods), 'open:day-end:2026-12-01T09:30:00.000Z');
  assert.equal(getReportOpeningBalanceKey('', '', { cutoffs: {}, fallback }), 'open:business-day:2026-12-01T09:30:00.000Z');
  assert.notEqual(getReportOpeningBalanceKey('', '', periods), getReportOpeningBalanceKey('', '', { cutoffs: {}, fallback }));
  assert.notEqual(getReportOpeningBalanceKey('', '', periods), getReportOpeningBalanceKey('', '', { cutoffs: {}, fallback: '2026-12-02T09:30:00.000Z' }));
});
