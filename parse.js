/**
 * parse.js — turns an Amazon cart page into a plain list of items.
 *
 * Shared by two callers (both load this file):
 *   - content.js   : parses the live cart page when you open it
 *   - offscreen.js : parses cart HTML that background.js fetched
 *
 * @param doc a DOM Document (the live page, or one made with DOMParser)
 * @returns array of { asin, title, price, qty, image }
 *
 * NOTE: this depends on Amazon's cart markup. If Amazon changes its layout and the
 * popup reports "No priced items found", the selectors below are what to update.
 */
function parseCart(doc) {
  // Only read the active cart, not the "Saved for later" section.
  const root = doc.querySelector('#sc-active-cart') || doc;
  const items = [];

  root.querySelectorAll('.sc-list-item[data-asin]').forEach((el) => {
    // ASIN = Amazon's unique product id; it's also how we build product links (/dp/<asin>).
    const asin = el.dataset.asin;
    if (!asin) return;

    // Price: Amazon usually exposes it as a data attribute; otherwise read the visible text and strip symbols.
    let price = parseFloat(el.dataset.price);
    if (!price) {
      const t = el.querySelector('.sc-product-price, .sc-price')?.textContent || '';
      price = parseFloat(t.replace(/[^0-9.]/g, ''));
    }

    const title = (el.querySelector('.sc-product-title, .a-truncate-full')?.textContent || asin).trim();

    // Product image: try the most specific selectors first, then any <img> in the row.
    // Ignore non-http sources (e.g. lazy-load placeholders).
    const imgEl = el.querySelector('img.sc-product-image') || el.querySelector('.sc-product-image img') || el.querySelector('img');
    let image = imgEl ? (imgEl.currentSrc || imgEl.src || '') : '';
    if (!/^https?:/.test(image)) image = '';

    // Keep the count separate from the unit price. Only the worker and
    // popup's whole-cart summary multiply prices by this quantity.
    const qty = parseInt(el.dataset.quantity || '1', 10) || 1;

    // Skip rows without a usable price (e.g. unavailable items).
    if (price > 0) items.push({ asin, title, price, qty, image });
  });

  return items;
}
