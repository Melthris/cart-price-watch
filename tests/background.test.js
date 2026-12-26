const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const source = readFileSync(join(__dirname, '..', 'background.js'), 'utf8');
const AU = 'amazon.com.au';
const item = (price, qty = 1, asin = 'B123456789') => ({ asin, title: asin, qty, price, image: '' });
const second = (price, qty) => item(price, qty, 'B987654321');

// Run the actual service worker with a clock and isolated browser services.
function worker(initial) {
  let state = initial, time = 10000, install, onMessage;
  const notifications = [];
  const event = { addListener() {} };
  const chrome = {
    storage: { local: {
      get: async () => ({ state: structuredClone(state) }),
      set: async data => { state = structuredClone(data.state); }
    } },
    runtime: {
      onInstalled: { addListener(fn) { install = fn; } },
      onStartup: event,
      onMessage: { addListener(fn) { onMessage = fn; } }
    },
    alarms: { onAlarm: event, create: async () => {} },
    notifications: {
      onClicked: event,
      create(id, options) { notifications.push({ id, ...options }); }
    }
  };
  const ctx = vm.createContext({ chrome, console, Date: { now: () => time } });
  vm.runInContext(source, ctx);
  const send = msg => new Promise((resolve, reject) =>
    onMessage(msg, {}, response => response.ok ? resolve() : reject(Error(response.error))));
  return {
    get state() { return state; },
    get record() { return state.items[item().asin]; },
    get cartAlerts() { return notifications.filter(n => n.id.startsWith('cart:')); },
    install, notifications, send,
    rule: (type, value = 0) => send({ type: 'setCartRule', rule: { type, value } }),
    check: (...items) => { time += 1000; return send({ type: 'cart', items, host: AU }); }
  };
}

test('reducing a quantity or removing an item is silent, including the next check', async () => {
  const w = worker();
  await w.rule('any');
  await w.check(item(10, 2), second(12));
  await w.check(item(10), second(12));
  await w.check(item(10));
  await w.check(item(10));
  assert.equal(w.state.cart.prevTotal, 10);
  assert.deepEqual(w.notifications, []);
  assert.equal(w.record.lastChange, undefined);
  assert.deepEqual(w.record.history, [{ at: 11000, price: 10 }, { at: 14000, price: 10 }]);
  assert.equal(w.state.items[second().asin], undefined);
});

test('a larger basket can still have a real net price drop, and an increase is silent for the cart', async () => {
  const w = worker();
  await w.rule('any');
  await w.check(item(10));
  await w.check(item(9));
  await w.check(item(8, 2), second(20));
  assert.equal(w.cartAlerts.length, 2);
  assert.match(w.cartAlerts[1].message, /2[.,]00 .*38[.,]00/);
  assert.equal(w.state.cart.prevTotal, 36);
  await w.check(item(9));
  assert.equal(w.cartAlerts.length, 2);
  assert.match(w.notifications.at(-1).title, /Price increase/);
});

test('cart changes use the net movement across all current quantities', async () => {
  const w = worker();
  await w.rule('any');
  await w.check(item(10, 5), second(10));
  await w.check(item(8), second(11, 2)); // -2 + 2 = 0
  assert.equal(w.cartAlerts.length, 0);
  await w.check(item(7), second(11, 2));
  await w.check(item(7), second(11, 2));
  assert.equal(w.cartAlerts.length, 1);
  assert.match(w.cartAlerts[0].message, /1[.,]00 .*30[.,]00/);
});

for (const [type, value] of [['target', 9], ['pct', 10], ['amt', 1]]) {
  test(type + ' needs a real drop even when the new quantity meets the threshold', async () => {
    const w = worker();
    await w.check(item(10, 2));
    await w.check(item(9, 2));
    await w.rule(type, value);
    await w.check(item(9));
    await w.check(item(9));
    assert.equal(w.cartAlerts.length, 0);
    await w.check(item(8));
    await w.check(item(8));
    assert.equal(w.cartAlerts.length, 1);
  });
}

test('unit prices are independent, persisted across restarts and unaffected by rule or high changes', async () => {
  const w = worker();
  await w.check(item(10, 2), second(30));
  await w.check(item(8, 3), second(30));
  await w.check(item(9, 1), second(30));
  const again = worker(w.state);
  await again.install();
  await again.send({ type: 'resetBaseline', asin: item().asin });
  assert.equal(again.record.baseline, 9);
  assert.equal(again.record.low.price, 8);
  assert.deepEqual(again.record.history.map(p => p.price), [10, 8, 9]);
  assert.deepEqual(again.state.items[second().asin].history.map(p => p.price), [30, 30]);
  assert.equal(w.notifications.length, 2);
});

test('upgrading uses only dated readings and keeps existing rules, highs and lows', async () => {
  const before = worker();
  await before.check(item(8));
  await before.check(item(10));
  await before.check(item(10));
  const old = before.state;
  const rec = before.record;
  delete rec.history;
  delete old.cart.domain;
  rec.baseline = 99;
  rec.rule = { type: 'target', value: 5 };
  const w = worker(old);
  await w.install();
  await w.install();
  assert.deepEqual(w.record.history, [
    { at: 11000, price: 8 }, { at: 12000, price: 10 }, { at: 13000, price: 10 }
  ]);
  assert.equal(w.record.baseline, 99);
  assert.equal(w.record.low.price, 8);
  assert.deepEqual(w.record.rule, rec.rule);
  assert.equal(w.notifications.length, 0);
  old.status = { error: 'Network error', lastCheck: 14000 };
  const failed = worker(old);
  await failed.install();
  assert.deepEqual(failed.record.history.map(p => p.at), [11000, 12000]);
});

test('history is bounded even if prices change at every check', async () => {
  const w = worker();
  for (let i = 0; i < 520; i++) await w.check(item(i + 1));
  assert.equal(w.record.history.length, 512);
  assert.equal(w.record.history[0].price, 9);
  assert.equal(w.record.history.at(-1).price, 520);
  assert.equal(w.record.low.price, 1);
});

test('unreadable carts preserve data and a different currency starts a fresh series', async () => {
  const w = worker();
  await w.rule('any');
  await w.check(item(10));
  const snapshot = w.state;
  await w.check();
  assert.deepEqual(w.state, snapshot);
  await w.send({ type: 'cart', host: 'amazon.de', items: [item(5)] });
  assert.deepEqual(w.record.history.map(p => p.price), [5]);
  assert.equal(w.record.baseline, 5);
  assert.equal(w.notifications.length, 0);
});

test('an already-met item target cannot label a quantity edit as a price drop', async () => {
  const w = worker();
  await w.check(item(10, 2));
  await w.send({ type: 'setRule', asin: item().asin, rule: { type: 'target', value: 10 } });
  await w.check(item(10));
  await w.check(item(10));
  assert.deepEqual(w.notifications, []);
  await w.check(item(9, 3));
  assert.equal(w.notifications.length, 1);
  assert.match(w.notifications[0].title, /Price drop/);
});
