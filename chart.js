// Keep each item's range selection across storage-driven redraws. The map
// lasts only for this popup session and never changes the recorded prices.
const historyRanges = new Map();
const DAY = 86400000;

function svgNode(tag, attrs) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

/**
 * Build an interactive SVG graph for one product using local observations.
 * The worker supplies ordered { at, price } pairs, with timestamps in
 * milliseconds and prices in the currency of the selected Amazon site.
 * popup.js provides the same money formatter used in the item card.
 */
function priceChart(asin, item, domain) {
  const history = item.history || [];
  const box = document.createElement('div');
  box.className = 'history';
  const header = document.createElement('div');
  header.className = 'row spread';
  const label = document.createElement('span');
  label.className = 'history-label';
  label.textContent = 'Unit price history';
  header.append(label);
  box.append(header);

  // One reading has no elapsed time. Wait for a second observation before
  // drawing a line, even when the two prices turn out to be equal.
  if (history.length < 2) {
    const hint = document.createElement('div');
    hint.className = 'mut first-price';
    hint.textContent = history.length
      ? 'First price saved. The graph starts with the next check.'
      : 'Waiting for a successful cart check.';
    if (history.length) hint.title = new Date(history[0].at).toLocaleString();
    box.append(hint);
    return box;
  }

  const ranges = document.createElement('div');
  ranges.className = 'ranges';
  const plot = document.createElement('div');
  plot.className = 'plot';
  header.append(ranges);
  box.append(plot);

  const key = domain + '/' + asin;
  const last = history.at(-1);
  const duration = last.at - history[0].at;
  if (duration > 7 * DAY) {
    for (const days of [7, 30, 0]) {
      const btn = document.createElement('button');
      btn.textContent = days ? days + 'D' : 'All';
      btn.title = days ? 'Last ' + days + ' days of tracking' : 'All saved prices';
      btn.setAttribute('aria-label', btn.title);
      btn.value = days;
      btn.onclick = () => { historyRanges.set(key, days); draw(days); };
      ranges.append(btn);
    }
  }

  // Anchor the window at the latest successful reading so a failed refresh
  // cannot move the graph past its data. Zero selects all retained history.
  function draw(days) {
    for (const btn of ranges.children) btn.setAttribute('aria-pressed', Number(btn.value) === days);
    label.textContent = 'Unit price history';
    const start = days ? Math.max(history[0].at, last.at - days * DAY) : history[0].at;
    // Carry the last known price across the left edge of a filtered range.
    // Its tooltip keeps the real observation time.
    const first = history.findLastIndex(p => p.at <= start);
    const points = history.slice(first);
    const prices = points.map(p => p.price);
    const high = Math.max(...prices), low = Math.min(...prices);
    const width = 300, height = 72;
    // Manual checks can be seconds apart and scheduled ones hours apart.
    // Space readings by elapsed time. A constant price sits halfway up
    // the plot, avoiding division by a zero price range.
    const x = p => 5 + Math.max(0, p.at - start) / (last.at - start) * (width - 10);
    const y = p => high === low ? height / 2 : 8 + (high - p.price) / (high - low) * (height - 16);
    const svg = svgNode('svg', {
      viewBox: '0 0 300 72', preserveAspectRatio: 'none', 'aria-hidden': true
    });

    // SVG fragment identifiers are shared by all graphs in the popup.
    const fillId = 'fill-' + asin;
    const fill = svgNode('linearGradient', { id: fillId, x2: 0, y2: 1 });
    fill.append(svgNode('stop', { offset: 0, 'stop-color': 'currentColor', 'stop-opacity': 0.19 }),
      svgNode('stop', { offset: 1, 'stop-color': 'currentColor', 'stop-opacity': 0.01 }));
    svg.append(fill);
    for (const line of [8, height / 2, height - 8]) {
      svg.append(svgNode('line', { x1: 5, x2: width - 5, y1: line, y2: line, class: 'gridline' }));
    }
    // Hold the last observed price horizontally until the next check.
    // The vertical step marks when we noticed the change. We don't know
    // the exact moment Amazon changed the price between observations.
    let path = 'M5 ' + y(points[0]);
    for (const p of points.slice(1)) path += ' H' + x(p) + ' V' + y(p);
    svg.append(svgNode('path', { d: path + ' V72 H5 Z', fill: 'url(#' + fillId + ')' }),
      svgNode('path', { d: path, class: 'price-line' }));
    // Skip individual markers on dense charts. All samples remain available
    // to pointer and keyboard inspection regardless of the marker count.
    if (points.length <= 24) {
      for (const p of points) {
        if (p.at >= start) svg.append(svgNode('circle', { cx: x(p), cy: y(p), r: 2, fill: 'currentColor' }));
      }
    }
    const guide = svgNode('line', { y1: 0, y2: height, class: 'guide' });
    const dot = svgNode('circle', { r: 4, class: 'point' });
    svg.append(guide, dot);

    const axis = document.createElement('div');
    axis.className = 'axis';
    for (const price of high === low ? [low] : [high, low]) {
      const tick = document.createElement('span');
      tick.textContent = money(price, domain);
      axis.append(tick);
    }
    const dates = document.createElement('div');
    dates.className = 'row spread dates';
    const sameDay = new Date(start).toDateString() === new Date(last.at).toDateString();
    const format = new Intl.DateTimeFormat(undefined, sameDay
      ? { timeStyle: last.at - start < 60000 ? 'medium' : 'short' }
      : { month: 'short', day: 'numeric', year: 'numeric' });
    for (const at of [start, last.at]) {
      const tick = document.createElement('span');
      tick.textContent = format.format(at);
      dates.append(tick);
    }
    plot.replaceChildren(svg, axis, dates);

    // A single focusable control per graph. Arrow keys inspect every saved
    // observation, even if several are too close to distinguish with a mouse.
    plot.tabIndex = 0;
    plot.setAttribute('role', 'slider');
    plot.setAttribute('aria-label', 'Unit price history for ' + item.title);
    plot.setAttribute('aria-valuemin', 1);
    plot.setAttribute('aria-valuemax', points.length);
    plot.setAttribute('aria-description', 'Use the arrow keys to inspect prices.');
    let index;
    function show(i, inspect = true) {
      index = i;
      const p = points[i];
      const detail = money(p.price, domain) + ' · ' + new Date(p.at).toLocaleString();
      plot.setAttribute('aria-valuenow', i + 1);
      plot.setAttribute('aria-valuetext', detail);
      dot.setAttribute('cx', x(p));
      dot.setAttribute('cy', y(p));
      guide.setAttribute('x1', x(p));
      guide.setAttribute('x2', x(p));
      guide.style.display = inspect ? '' : 'none';
      label.textContent = inspect ? detail : 'Unit price history';
    }
    const reset = () => show(points.length - 1, false);
    plot.onpointermove = plot.onpointerdown = e => {
      // The currency labels change the SVG's displayed width. Convert CSS
      // pixels back into viewBox units before finding the nearest sample.
      const rect = svg.getBoundingClientRect();
      const pos = (e.clientX - rect.left) * width / rect.width;
      let nearest = 0;
      for (let i = 1; i < points.length; i++) {
        if (Math.abs(x(points[i]) - pos) < Math.abs(x(points[nearest]) - pos)) nearest = i;
      }
      if (nearest !== index || guide.style.display === 'none') show(nearest);
    };
    plot.onfocus = () => show(index);
    plot.onblur = reset;
    plot.onpointerleave = () => { if (document.activeElement !== plot) reset(); };
    plot.onkeydown = e => {
      switch (e.key) {
        case 'ArrowLeft': case 'ArrowDown': show(Math.max(0, index - 1)); break;
        case 'ArrowRight': case 'ArrowUp': show(Math.min(points.length - 1, index + 1)); break;
        case 'Home': show(0); break;
        case 'End': show(points.length - 1); break;
        default: return;
      }
      e.preventDefault();
    };
    reset();
  }

  draw(historyRanges.get(key) || 0);
  return box;
}
