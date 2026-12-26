/**
 * popup.js — the UI shown when you click the toolbar icon.
 *
 * It never changes stored data itself. It reads the saved "state" (written by background.js),
 * draws it, and sends messages to the background script when you change something.
 * Whenever the stored state changes, the popup re-renders automatically.
 */

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** Shorthand for document.querySelector. */
const $ = (s) => document.querySelector(s);

/** Send a message to background.js (rule changes, settings, refresh requests). */
const send = (m) => chrome.runtime.sendMessage(m);

// Supported Amazon sites and the currency each uses.
const CUR = { 'amazon.com.au': 'AUD', 'amazon.com': 'USD', 'amazon.co.uk': 'GBP', 'amazon.ca': 'CAD', 'amazon.de': 'EUR' };

/** Format a number as money for the given Amazon domain. */
const money = (n, d) => new Intl.NumberFormat(undefined, { style: 'currency', currency: CUR[d] || 'AUD' }).format(n);

// Human-readable names for each rule type shown in the dropdowns.
const LABELS = { any: 'Any drop', pct: '% drop from high', amt: '$ drop from high', target: 'At or below price', none: 'Off' };

/** Open a URL in a new browser tab. */
const openTab = (url) => chrome.tabs.create({ url });

/**
 * Create a link that opens in a new tab.
 * (Plain links inside an extension popup don't navigate reliably, so we handle the click ourselves.)
 */
function link(url, text) {
  const a = document.createElement('a');
  a.href = url; a.textContent = text; a.title = text;
  a.onclick = (e) => { e.preventDefault(); openTab(url); };
  return a;
}

// ---------------------------------------------------------------------------
// Rule editor widget
// ---------------------------------------------------------------------------

/**
 * Build the "rule type dropdown + number box" control used for each item and for the whole cart.
 *
 * @param rule     current rule { type, value }
 * @param types    which rule types to offer, in order (the first listed appears first in the dropdown)
 * @param onChange called with the new { type, value } whenever the user edits either control
 * @param name identifies this item or the whole cart in the accessible control labels
 * @returns a DocumentFragment containing the two controls
 */
function ruleEditor(rule, types, onChange, name) {
  const frag = document.createDocumentFragment();

  // Dropdown of rule types.
  const sel = document.createElement('select');
  sel.setAttribute('aria-label', 'Price alert for ' + name);
  types.forEach((t) => sel.add(new Option(LABELS[t], t, false, t === rule.type)));

  // Number input for the threshold value (% or currency amount depending on the type).
  const inp = document.createElement('input');
  inp.setAttribute('aria-label', 'Threshold for ' + name);
  inp.type = 'number'; inp.min = '0'; inp.step = '0.01'; inp.value = rule.value || '';
  inp.placeholder = rule.type === 'pct' ? '%' : '$';

  // Only show the number box for rule types that need a value ('any' and 'none' don't).
  const sync = () => (inp.style.display = ['pct', 'amt', 'target'].includes(sel.value) ? '' : 'none');
  sync();

  // On any edit: update visibility/placeholder and report the new rule.
  const fire = () => {
    sync();
    inp.placeholder = sel.value === 'pct' ? '%' : '$';
    onChange({ type: sel.value, value: parseFloat(inp.value) || 0 });
  };
  sel.onchange = fire; inp.onchange = fire;

  frag.append(sel, inp);
  return frag;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

/**
 * Draw the whole popup from a state object. Called on open and again every time storage changes.
 * It rebuilds the controls from scratch each time, which keeps the code simple.
 */
function render(s) {
  const d = s.settings.domain;
  // Store selection changes immediately. The next successful cart read
  // supplies the matching data. Hide old prices until the currencies agree.
  const waitingForStore = s.cart.domain && s.cart.domain !== d;

  // "Open basket" link at the top.
  const basket = $('#basket');
  basket.href = `https://www.${d}/gp/cart/view.html`;
  basket.onclick = (e) => { e.preventDefault(); openTab(basket.href); };

  // Status line and any error from the last check.
  $('#status').textContent = !waitingForStore && s.status.lastCheck ? 'Last checked ' + new Date(s.status.lastCheck).toLocaleString() : 'Open your Amazon cart once, or press Check now.';
  $('#err').textContent = s.status.error || '';

  // Amazon site selector.
  const dom = $('#domain'); dom.replaceChildren();
  Object.keys(CUR).forEach((x) => dom.add(new Option(x, x, false, x === d)));
  dom.onchange = () => send({ type: 'setSettings', settings: { domain: dom.value } });

  // How often the background check runs.
  const iv = $('#interval'); iv.replaceChildren();
  [[15, 'Every 15 min'], [30, 'Every 30 min'], [60, 'Hourly'], [180, 'Every 3 hrs']].forEach(([v, t]) => iv.add(new Option(t, v, false, v === s.settings.interval)));
  iv.onchange = () => send({ type: 'setSettings', settings: { interval: +iv.value } });

  // Notification toggles. They default to ON, so only an explicit `false` means off.
  const nc = $('#notifyChanges');
  nc.checked = s.settings.notifyChanges !== false;
  nc.onchange = () => send({ type: 'setSettings', settings: { notifyChanges: nc.checked } });

  const nl = $('#notifyLowest');
  nl.checked = s.settings.notifyLowest !== false;
  nl.onchange = () => send({ type: 'setSettings', settings: { notifyLowest: nl.checked } });

  // Sort items by percentage drop from their highest seen price (biggest drop first).
  // Items that haven't dropped have 0% and keep their original order below the rest.
  const pctDrop = (i) => (i.baseline > 0 ? (i.baseline - i.price) / i.baseline : 0);
  const items = waitingForStore ? [] : Object.entries(s.items).sort((a, b) => pctDrop(b[1]) - pctDrop(a[1]));

  // The highs may have occurred on different days. This reference total
  // uses the same quantities as the worker's percentage and amount rules.
  const total = items.reduce((t, [, i]) => t + i.price * (i.qty || 1), 0);
  const base = items.reduce((t, [, i]) => t + i.baseline * (i.qty || 1), 0);
  const cartTotal = $('#cartTotal');
  cartTotal.textContent = items.length ? money(total, d) : '';
  const highest = document.createElement('div');
  highest.className = 'mut';
  highest.textContent = items.length ? money(base, d) + ' at highest seen' : 'No items tracked yet';
  cartTotal.append(highest);

  // Whole-cart rule editor (this one also offers "Off").
  const cr = $('#cartRule');
  cr.replaceChildren(ruleEditor(s.cart.rule, ['none', 'any', 'pct', 'amt', 'target'], (rule) => send({ type: 'setCartRule', rule }), 'whole cart'));

  // One card per item.
  const list = $('#items'); list.replaceChildren();
  items.forEach(([asin, i]) => {
    const card = document.createElement('div'); card.className = 'card';

    // Title, linking to the product page.
    const t = document.createElement('div'); t.className = 'title';
    const itemUrl = `https://www.${d}/dp/${asin}`;
    t.append(link(itemUrl, i.title));

    // Details block: current price, drop from highest, lowest seen, last change.
    const prices = document.createElement('div'); prices.className = 'row prices';
    const current = document.createElement('span'); current.className = 'price';
    current.textContent = money(i.price, d);
    prices.append(current);
    if (i.qty > 1) {
      const count = document.createElement('span'); count.className = 'mut';
      count.textContent = 'each × ' + i.qty;
      prices.append(count);
    }
    const drop = i.baseline - i.price;
    if (drop > 0.001) {
      const b = document.createElement('span'); b.className = 'down';
      b.textContent = `↓ ${money(drop, d)} (${((drop / i.baseline) * 100).toFixed(1)}%) from high`;
      prices.append(b);
    }
    const p = document.createElement('div'); p.className = 'mut facts';
    if (i.low) {
      const l = document.createElement('div');
      l.textContent = `Lowest seen: ${money(i.low.price, d)} · ${new Date(i.low.at).toLocaleDateString()}`;
      // "At lowest" badge only makes sense if the price has actually come down from its high.
      if (i.price <= i.low.price + 0.001 && i.baseline - i.price > 0.001) {
        const b = document.createElement('span'); b.className = 'low'; b.textContent = 'At lowest'; l.append(b);
      }
      p.append(l);
    }
    if (i.lastChange) {
      const c = document.createElement('div');
      c.textContent = `Last change: ${money(i.lastChange.from, d)} → ${money(i.lastChange.to, d)} · ${new Date(i.lastChange.at).toLocaleDateString()}`;
      p.append(c);
    }

    // Reset high only changes the reference for future alerts. Leave the
    // observed price history and lowest price visible on this card.
    const row = document.createElement('div'); row.className = 'row rule';
    row.append(ruleEditor(i.rule, ['any', 'pct', 'amt', 'target', 'none'], (rule) => send({ type: 'setRule', asin, rule }), i.title));
    const rb = document.createElement('button'); rb.textContent = 'Reset high'; rb.title = 'Treat the current price as the new reference';
    rb.onclick = () => send({ type: 'resetBaseline', asin });
    row.append(rb);

    const product = document.createElement('div'); product.className = 'product';
    const body = document.createElement('div'); body.className = 'details';
    body.append(t, prices);
    if (i.image) {
      const im = document.createElement('img');
      im.src = i.image; im.width = 56; im.height = 56; im.alt = '';
      const ia = document.createElement('a');
      ia.className = 'photo'; ia.setAttribute('aria-label', i.title);
      ia.href = itemUrl; ia.onclick = (e) => { e.preventDefault(); openTab(itemUrl); };
      ia.append(im); product.append(ia);
    }
    product.append(body);
    card.append(product, priceChart(asin, i, d), p, row);
    list.append(card);
  });
}

// ---------------------------------------------------------------------------
// Startup and event wiring
// ---------------------------------------------------------------------------

/** Read saved state (or an empty default on first run) and draw it. */
async function load() {
  const { state } = await chrome.storage.local.get('state');
  // Files may have changed on disk while the browser still has the old
  // worker cached. Older workers don't recognise the migration message.
  if (state && Object.values(state.items).some(i => !i.history)) {
    const result = await send({ type: 'upgradeHistory' }).catch(() => null);
    if (result?.ok) return; // storage.onChanged will render the migrated state
    render(state);
    $('#err').textContent = result?.error || 'Reload Cart Price Watch on the Extensions page to finish updating.';
    return;
  }
  render(state || { settings: { domain: 'amazon.com.au', interval: 60 }, cart: { rule: { type: 'none', value: 0 } }, items: {}, status: {} });
}

// Re-draw whenever background.js saves new state (new prices, rule changes, etc.).
chrome.storage.onChanged.addListener((c) => c.state && load());

// "Check now": ask the background script to fetch the cart immediately.
$('#check').onclick = async () => { $('#check').textContent = 'Checking…'; await send({ type: 'refresh' }); $('#check').textContent = 'Check now'; };

load();
