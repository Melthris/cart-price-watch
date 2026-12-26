/**
 * background.js — the extension's service worker.
 *
 * Responsibilities:
 *   1. Every N minutes, fetch the Amazon cart page using the user's logged-in session.
 *   2. Compare the prices found against what we stored last time.
 *   3. Fire desktop notifications (price change, new lowest, threshold hit).
 *   4. Handle messages from the popup (rule changes, settings, "check now")
 *      and from the content script (which reports the cart when you open it).
 *
 * All persistent data lives in chrome.storage.local under a single key, "state":
 *   {
 *     settings: { domain, interval, notifyChanges, notifyLowest },
 *     cart:     { rule, domain, prevTotal, lastNotified },  // whole-cart rule + bookkeeping
 *     items:    { [asin]: { title, image, qty, price,       // one record per cart item
 *                           baseline, low, lastChange,
 *                           history: [{ at, price }],     // oldest first, one unit per reading
 *                           rule, lastNotified } },
 *     status:   { lastCheck, error }
 *   }
 */

// Currency used to format prices for each supported Amazon site.
const CURRENCY = { 'amazon.com.au': 'AUD', 'amazon.com': 'USD', 'amazon.co.uk': 'GBP', 'amazon.ca': 'CAD', 'amazon.de': 'EUR' };

// Factory for a fresh state object (a function so each caller gets its own copy).
const DEFAULT = () => ({
  settings: { domain: 'amazon.com.au', interval: 60, notifyChanges: true, notifyLowest: true },
  cart: { rule: { type: 'none', value: 0 }, prevTotal: null, lastNotified: null },
  items: {},
  status: { lastCheck: null, error: null }
});

// ---------------------------------------------------------------------------
// State access
// ---------------------------------------------------------------------------

// All state changes are queued onto this promise chain so that two events arriving
// at the same time (e.g. an alarm and a popup click) can't overwrite each other.
let chain = Promise.resolve();

/**
 * Safely read-modify-write the stored state.
 * `fn` receives the state object, mutates it in place, and may return a value.
 * The (mutated) state is saved afterwards. Returns a promise for fn's result.
 */
function mutate(fn) {
  const run = chain.then(async () => {
    const { state } = await chrome.storage.local.get('state');
    const s = state || DEFAULT();
    const result = await fn(s);
    await chrome.storage.local.set({ state: s });
    return result;
  });
  // Keep the chain alive even if this step throws, so later steps still run.
  chain = run.catch((e) => console.error(e));
  return run;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Format a number as money for the given Amazon domain, e.g. money(12.5, 'amazon.com.au') -> "$12.50". */
const money = (n, d) => new Intl.NumberFormat(undefined, { style: 'currency', currency: CURRENCY[d] || 'AUD' }).format(n);

/**
 * Decide whether a threshold rule has been met.
 *
 * @param rule     { type, value } — type is one of:
 *                   'any'    -> price fell since the previous check
 *                   'pct'    -> price is at least `value` percent below the baseline
 *                   'amt'    -> price is at least `value` (currency units) below the baseline
 *                   'target' -> price is at or below `value`
 *                   anything else (e.g. 'none') -> never fires
 * @param baseline the highest price seen (the reference point for pct/amt)
 * @param price    the current price
 * @param prev     the price at the previous check (used by 'any')
 * The 0.001 margins avoid false triggers from floating-point noise.
 */
function fires(rule, baseline, price, prev) {
  const v = Number(rule.value) || 0;
  switch (rule.type) {
    case 'any': return price < prev - 0.001;
    case 'pct': return baseline > 0 && ((baseline - price) / baseline) * 100 >= v && v > 0;
    case 'amt': return baseline - price >= v && v > 0;
    case 'target': return v > 0 && price <= v;
    default: return false;
  }
}

// A threshold can already be met when a rule is set, or become satisfied
// just by changing quantities. Only announce an actual, unreported drop.
function isNewDrop(price, previous, lastNotified) {
  return price < previous - 0.001 && (lastNotified == null || price < lastNotified - 0.001);
}

/**
 * Show a desktop notification.
 * @param id      used to work out what to open when clicked: an ASIN, or 'cart'
 * @param title   bold first line
 * @param message body text
 * @param image   optional product image URL, used as the notification icon
 */
function notify(id, title, message, image) {
  // A timestamp suffix makes every notification unique so they stack instead of replacing each other.
  const nid = id + ':' + Date.now();
  const opts = { type: 'basic', title, message, priority: 2 };
  // Use the product photo as the icon; fall back to the default icon if Chrome can't load it.
  chrome.notifications.create(nid, { ...opts, iconUrl: image || 'icon128.png' }, () => {
    if (chrome.runtime.lastError && image) chrome.notifications.create(nid, { ...opts, iconUrl: 'icon128.png' });
  });
}

// Bound the storage needed per ASIN. The all-time low and the high used
// for alerts live separately, so pruning the graph cannot change a rule.
const HISTORY_LIMIT = 512;

/**
 * Append a unit price at a check time in milliseconds since the Unix epoch.
 * For a run of identical prices, keep its start and move its end forward.
 * This preserves the duration of a flat line even with frequent checks.
 * Equal timestamps share one point, with the latest reading taking priority.
 */
function recordPrice(rec, at, price) {
  const history = rec.history;
  const last = history.at(-1);
  // Keep the time axis ordered if the system clock has moved backwards.
  if (last && last.at > at) return;
  if (last && (last.at === at || (last.price === price && history.at(-2)?.price === price))) {
    history.pop();
  }
  history.push({ at, price });
  if (history.length > HISTORY_LIMIT) history.shift();
}

// v1.3 stored only a dated low, the last change and the most recent check.
// The previous high and lastChange.from have no observation time of their own.
function upgradeHistory(s) {
  s.cart.domain ??= s.settings.domain;
  for (const rec of Object.values(s.items)) {
    // Install, popup and cart events can each request this migration.
    // An empty array also counts as migrated if there were no dated readings.
    if (rec.history) continue;
    rec.history = [];
    const known = [
      rec.low,
      rec.lastChange && { at: rec.lastChange.at, price: rec.lastChange.to },
      // A failed refresh updates lastCheck without observing a price.
      !s.status.error && { at: s.status.lastCheck, price: rec.price }
    ];
    known.filter(p => p && Number.isFinite(p.at) && p.at > 0 && Number.isFinite(p.price) && p.price > 0)
      .sort((a, b) => a.at - b.at)
      .forEach(p => recordPrice(rec, p.at, p.price));
  }
}

/**
 * Price today's basket twice, once at the previous unit prices and once
 * at the current prices. Call this before updating the saved item records.
 *
 * For example, going from two $10 units to three $9 units compares $30
 * with $27. The $3 saving is real even though the checkout total rose.
 * A new item has the same price on both sides. A removed item contributes
 * to neither side. The returned "changed" flag tracks membership and
 * quantity edits so an old notification total can be retired.
 */
function compareBasket(items, previous) {
  let before = 0, now = 0;
  let changed = items.length !== Object.keys(previous).length;
  for (const { asin, price, qty } of items) {
    const old = previous[asin];
    if (!old || old.qty !== qty) changed = true;
    before += (old?.price ?? price) * qty;
    now += price * qty;
  }
  return { before, now, changed };
}

// ---------------------------------------------------------------------------
// Core logic: compare freshly scraped prices with stored ones and send alerts
// ---------------------------------------------------------------------------

/**
 * Process a freshly scraped list of cart items.
 *
 * @param items array of { asin, title, price, qty, image } from parse.js
 * @param host Amazon domain observed on the page or selected when the fetch began
 * @param fromRefresh true for scheduled and manual requests, false for live cart pages
 *
 * For each item this updates its record (price, highest, lowest, last change) and then
 * sends at most ONE notification, chosen in this priority order:
 *   1. a threshold rule you set was met
 *   2. a new lowest price was reached (if enabled)
 *   3. the price simply changed, up or down (if enabled)
 * Afterwards it drops items that left the cart and evaluates the whole-cart rule.
 */
async function processItems(items, host, fromRefresh = false) {
  if (!items.length) return;
  await mutate((s) => {
    // Ignore a background request that finished after switching stores.
    if (fromRefresh && host !== s.settings.domain) return;
    upgradeHistory(s);
    if (host && CURRENCY[host]) s.settings.domain = host;
    const d = s.settings.domain;
    if (s.cart.domain !== d) {
      // As with removed items, retire the previous cart. Even identical
      // ASINs in different stores may be priced in different currencies.
      s.items = {};
      s.cart.domain = d;
    }
    // Give the cart status, history points and price changes one timestamp
    // so a single check can be identified across all the products it read.
    const checkedAt = Date.now();
    const { before, now, changed: basketChanged } = compareBasket(items, s.items);
    s.status = { lastCheck: checkedAt, error: null };

    // ---- per-item checks ----
    for (const it of items) {
      let rec = s.items[it.asin];
      const isNew = !rec; // first time we've seen this item: record it but don't alert

      if (isNew) {
        rec = s.items[it.asin] = {
          title: it.title,
          baseline: it.price,                       // highest price seen (starts at current)
          price: it.price,                          // current price
          lastNotified: null,                       // price we last alerted a threshold for (prevents repeat alerts)
          rule: { type: 'any', value: 0 },          // default rule: alert on any drop
          qty: it.qty,
          image: '',
          history: [],
          low: { price: it.price, at: checkedAt }   // lowest price seen
        };
      }

      const prev = rec.price; // price at the previous check
      // Quantity affects the basket totals only. A change from two units
      // to one must still draw a flat line if the unit price stayed put.
      recordPrice(rec, checkedAt, it.price);
      rec.title = it.title; rec.qty = it.qty; rec.price = it.price;
      if (it.image) rec.image = it.image;

      // Remember the most recent change so the popup can show "was X, now Y".
      const changed = Math.abs(it.price - prev) > 0.001;
      if (changed) rec.lastChange = { from: prev, to: it.price, at: checkedAt };

      // Percentage and amount rules use the high since the last manual reset.
      // "Any drop" compares against the previous reading instead.
      rec.baseline = Math.max(rec.baseline, it.price);

      // Track the lowest price seen; `newLow` holds the old low if we just beat it.
      let newLow = false;
      if (!rec.low) {
        rec.low = { price: it.price, at: checkedAt }; // items stored by older versions have no low yet
      } else if (it.price < rec.low.price - 0.001) {
        const prevLow = rec.low.price;
        rec.low = { price: it.price, at: checkedAt };
        newLow = !isNew && { prevLow };
      }

      // 1) Threshold rule. `lastNotified` stops the same price level from alerting repeatedly;
      //    it resets once the rule stops being met, so a later dip alerts again.
      const hit = !isNew && fires(rec.rule, rec.baseline, it.price, prev);
      let sent = false;
      if (hit && isNewDrop(it.price, prev, rec.lastNotified)) {
        rec.lastNotified = it.price;
        sent = true;
        const was = rec.rule.type === 'any' ? prev : rec.baseline;
        notify(it.asin, 'Price drop: ' + money(it.price, d), `${it.title.slice(0, 90)}\nWas ${money(was, d)}`, rec.image);
      } else if (!hit) {
        rec.lastNotified = null;
      }

      // 2) New lowest price (only if no threshold alert already went out for this item).
      if (!sent && newLow && s.settings.notifyLowest !== false) {
        sent = true;
        notify(it.asin, 'New lowest price: ' + money(it.price, d), `${it.title.slice(0, 90)}\nPrevious lowest ${money(newLow.prevLow, d)}`, rec.image);
      }

      // 3) Plain "price changed" alert (up or down) when nothing more specific was sent.
      if (!isNew && changed && !sent && s.settings.notifyChanges !== false) {
        const up = it.price > prev;
        notify(it.asin, (up ? 'Price increase: ' : 'Price drop: ') + money(it.price, d), `${it.title.slice(0, 90)}\nWas ${money(prev, d)}`, rec.image);
      }
    }

    // ---- forget items that have left the cart ----
    const present = new Set(items.map((i) => i.asin));
    for (const a of Object.keys(s.items)) if (!present.has(a)) delete s.items[a];

    // ---- whole-cart check ----
    // "base" prices today's quantities at each item's high. "before" prices
    // them at the previous reading. The saved prevTotal is the actual basket
    // total for this check and can include different quantities next time.
    const base = items.reduce((t, i) => t + s.items[i.asin].baseline * i.qty, 0);
    s.cart.prevTotal = now;
    // A previous notification total only applies to the same basket.
    if (basketChanged) s.cart.lastNotified = null;
    const rule = s.cart.rule;
    if (rule.type !== 'none') {
      const hit = fires(rule, base, now, before);
      if (hit && isNewDrop(now, before, s.cart.lastNotified)) {
        s.cart.lastNotified = now;
        const was = rule.type === 'any' ? before : base;
        notify('cart', 'Cart total dropped: ' + money(now, d), `Down ${money(was - now, d)} from ${money(was, d)}`);
      } else if (!hit) s.cart.lastNotified = null;
    }
  });
}

// ---------------------------------------------------------------------------
// Fetching the cart in the background
// ---------------------------------------------------------------------------

/**
 * Service workers have no DOM, so HTML parsing happens in an "offscreen document"
 * (a hidden page, see offscreen.html). Create it if it doesn't already exist.
 */
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['DOM_PARSER'], justification: 'Parse cart HTML' });
}

/**
 * Fetch the cart page with the user's Amazon cookies, parse it, and process the result.
 * Any problem (signed out, CAPTCHA, empty/unparseable page, network error) is stored in
 * `status.error` so the popup can display it.
 */
async function refresh() {
  const { state } = await chrome.storage.local.get('state');
  const d = (state || DEFAULT()).settings.domain;
  const fail = (error) => mutate((s) => {
    if (s.settings.domain === d) s.status = { lastCheck: Date.now(), error };
  });
  try {
    const res = await fetch(`https://www.${d}/gp/cart/view.html`, { credentials: 'include' });
    const html = await res.text();
    // Amazon redirects to a sign-in page when the session has expired.
    if (/\/ap\/signin/.test(res.url) || /name="signIn"/.test(html)) return fail('Signed out of Amazon — log in and it will resume.');
    // Too many automated requests can trigger a CAPTCHA page instead of the cart.
    if (/captcha/i.test(html)) return fail('Amazon asked for a CAPTCHA. Open your cart once in the browser.');
    // Hand the HTML to the offscreen document and get the parsed items back.
    await ensureOffscreen();
    const items = await chrome.runtime.sendMessage({ target: 'offscreen', html });
    if (!items || !items.length) return fail('No priced items found in the cart (or the page layout changed).');
    await processItems(items, d, true);
  } catch (e) {
    await fail('Check failed: ' + e.message);
  }
}

// ---------------------------------------------------------------------------
// Scheduling and event wiring
// ---------------------------------------------------------------------------

/** Schedule the next check in a minute, then use the selected interval with a 15-minute minimum. */
async function schedule() {
  const { state } = await chrome.storage.local.get('state');
  const mins = (state || DEFAULT()).settings.interval;
  await chrome.alarms.create('check', { periodInMinutes: Math.max(15, mins), delayInMinutes: 1 });
}

chrome.runtime.onInstalled.addListener(async () => {
  await mutate(upgradeHistory);
  await schedule();
});
chrome.runtime.onStartup.addListener(schedule);
chrome.alarms.onAlarm.addListener((a) => a.name === 'check' && refresh()); // alarm fired: check the cart

// Clicking a notification opens the product page (or the cart for whole-cart alerts).
// The notification id is "<asin or 'cart'>:<timestamp>", so the part before ':' says what to open.
chrome.notifications.onClicked.addListener(async (id) => {
  const { state } = await chrome.storage.local.get('state');
  const d = (state || DEFAULT()).settings.domain;
  const asin = id.split(':')[0];
  chrome.tabs.create({ url: asin === 'cart' ? `https://www.${d}/gp/cart/view.html` : `https://www.${d}/dp/${asin}` });
});

/**
 * Messages from other parts of the extension:
 *   cart          (content script) — you opened the cart page; here are the items
 *   refresh       (popup)          — "Check now"
 *   upgradeHistory (popup)         — import legacy readings if no update event ran
 *   setRule       (popup)          — change one item's threshold rule
 *   setCartRule   (popup)          — change the whole-cart rule
 *   resetBaseline (popup)          — make an item's current price its new reference ("Reset high")
 *   setSettings   (popup)          — update domain / interval / notification toggles
 * Messages tagged target:'offscreen' are for the offscreen document and are ignored here.
 */
chrome.runtime.onMessage.addListener((m, _s, send) => {
  if (m.target === 'offscreen') return;
  // Wrap an async job: reply {ok:true} on success or {ok:false,error} on failure.
  // Returning true keeps the message channel open until the reply is sent.
  const done = (p) => { p.then(() => send({ ok: true })).catch((e) => send({ ok: false, error: e.message })); return true; };
  switch (m.type) {
    case 'cart': return done(processItems(m.items, m.host));
    case 'refresh': return done(refresh());
    case 'upgradeHistory': return done(mutate(upgradeHistory));
    case 'setRule': return done(mutate((s) => { const r = s.items[m.asin]; if (r) { r.rule = m.rule; r.lastNotified = null; } }));
    case 'setCartRule': return done(mutate((s) => { s.cart.rule = m.rule; s.cart.lastNotified = null; }));
    case 'resetBaseline': return done(mutate((s) => { const r = s.items[m.asin]; if (r) { r.baseline = r.price; r.lastNotified = null; } }));
    case 'setSettings': return done(mutate((s) => {
      s.cart.domain ??= s.settings.domain;
      Object.assign(s.settings, m.settings);
    }).then(schedule));
  }
});
