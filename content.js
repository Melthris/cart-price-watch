/**
 * content.js — runs inside Amazon cart pages (see "content_scripts" in manifest.json).
 *
 * When you open your cart it reads the items straight off the page and sends them to the
 * background service worker, so prices are refreshed immediately instead of waiting for the next
 * scheduled check. `parseCart` comes from parse.js, which is loaded first.
 */

// Wait ~1.5s because Amazon renders parts of the cart after the page loads.
setTimeout(() => {
  const items = parseCart(document);
  // Also send the site (e.g. "amazon.com.au") so the extension follows the domain you use.
  if (items.length) chrome.runtime.sendMessage({ type: 'cart', items, host: location.hostname.replace(/^www\./, '') });
}, 1500);
