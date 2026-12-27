import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startDashboardLiveRefresh } from './dashboardLiveRefresh.js';

function setup(t, refresh, options) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const previousDocument = globalThis.document;
  const listeners = new Map();
  globalThis.document = {
    visibilityState: 'visible',
    addEventListener: (name, callback) => listeners.set(name, callback),
    removeEventListener: (name) => listeners.delete(name),
  };
  t.after(() => {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  });

  const handlers = [];
  const topics = [];
  let removed = false;
  const channel = {
    on: (type, filter, callback) => {
      handlers.push({ type, ...filter, callback });
      return channel;
    },
    subscribe: () => channel,
  };
  const supabase = {
    channel: (topic) => {
      topics.push(topic);
      return channel;
    },
    removeChannel: () => { removed = true; },
  };
  const stop = startDashboardLiveRefresh(supabase, refresh, options);
  return { handlers, listeners, topics, supabase, stop, isRemoved: () => removed };
}

test('refreshes for live changes, polls as a fallback, and stops cleanly', async (t) => {
  let refreshes = 0;
  const { handlers, listeners, stop, isRemoved } = setup(t, async () => { refreshes += 1; });
  await Promise.resolve();
  assert.equal(refreshes, 1);
  assert.ok(handlers.some((handler) => handler.table === 'orders' && handler.event === 'INSERT'));
  assert.ok(handlers.some((handler) => handler.table === 'branch_stock' && handler.event === 'UPDATE'));
  assert.ok(handlers.every((handler) => handler.event !== 'DELETE'));

  handlers[0].callback();
  handlers[1].callback();
  t.mock.timers.tick(250);
  await Promise.resolve();
  assert.equal(refreshes, 2);

  t.mock.timers.tick(14750);
  await Promise.resolve();
  assert.equal(refreshes, 3);

  listeners.get('visibilitychange')();
  t.mock.timers.tick(250);
  await Promise.resolve();
  assert.equal(refreshes, 4);

  stop();
  assert.equal(isRemoved(), true);
  assert.equal(listeners.size, 0);
  handlers[0].callback();
  t.mock.timers.tick(30000);
  assert.equal(refreshes, 4);
});

test('refreshes for deleted report records when configured', async (t) => {
  let refreshes = 0;
  const { handlers, stop } = setup(t, async () => { refreshes += 1; }, {
    tables: ['orders', 'purchases'],
    events: ['INSERT', 'UPDATE', 'DELETE'],
  });
  await Promise.resolve();
  assert.equal(handlers.length, 6);
  handlers.find((handler) => handler.table === 'purchases' && handler.event === 'DELETE').callback();
  t.mock.timers.tick(250);
  await Promise.resolve();
  assert.equal(refreshes, 2);
  stop();
});

test('uses a fresh channel when the dashboard is resubscribed', async (t) => {
  const { topics, supabase, stop } = setup(t, async () => {});
  await Promise.resolve();
  stop();
  const stopAgain = startDashboardLiveRefresh(supabase, async () => {});
  await Promise.resolve();
  assert.notEqual(topics[0], topics[1]);
  stopAgain();
});

test('coalesces updates while a refresh is still running', async (t) => {
  let finish;
  let refreshes = 0;
  const { handlers, stop } = setup(t, () => {
    refreshes += 1;
    return refreshes === 1 ? new Promise((resolve) => { finish = resolve; }) : Promise.resolve();
  });
  handlers[0].callback();
  t.mock.timers.tick(250);
  assert.equal(refreshes, 1);
  finish();
  await Promise.resolve();
  t.mock.timers.tick(250);
  await Promise.resolve();
  assert.equal(refreshes, 2);
  stop();
});
