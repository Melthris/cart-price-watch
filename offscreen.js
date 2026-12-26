/**
 * offscreen.js — runs in a hidden page (offscreen.html) created by background.js.
 *
 * Service workers can't parse HTML (no DOMParser), so background.js sends the fetched cart HTML
 * here, we parse it with parse.js, and reply with the list of items.
 */
chrome.runtime.onMessage.addListener((msg, _s, send) => {
  if (msg.target !== 'offscreen') return; // ignore messages meant for other parts of the extension
  const doc = new DOMParser().parseFromString(msg.html, 'text/html');
  send(parseCart(doc));
});
