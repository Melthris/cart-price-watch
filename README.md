# Cart Price Watch

Track Amazon cart prices in Chrome and Brave. See a price history graph for each item, set a target price, or get an alert when the same basket costs less.

**[Download ZIP](https://github.com/Melthris/cart-price-watch/archive/refs/heads/main.zip)** · [Install](#install-in-chrome-or-brave) · [Update](#update-an-existing-copy) · [Privacy](#data-and-permissions) · [MIT licence](LICENSE)

## Install in Chrome or Brave

1. Download the ZIP above and extract it into a folder you plan to keep. No build or package manager is required.
2. Enter `chrome://extensions` in Chrome or `brave://extensions` in Brave.
3. Turn on **Developer mode**, click **Load unpacked**, and select the extracted folder that contains `manifest.json`.
4. Sign in to Amazon in the same browser profile and open your cart. Open **Cart Price Watch** from the browser's Extensions menu to see the first reading.
5. Choose a check interval or click **Check now**. A graph appears after the second successful reading, even if the price stays flat.

Supported Amazon sites are Australia, the US, the UK, Canada and Germany. The default is Australia. Opening a supported cart with priced items switches tracking to that site.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/popup-dark.png">
  <img src="docs/popup-light.png" width="380" alt="Sample cart with headphones at $109 each and a charging cable at $16, with individual price graphs and alert controls">
</picture>

*Example prices from a simulated cart.*

## Set up alerts

Choose a rule beside an item or next to **Whole cart**. The first check establishes a starting price.

| Rule | When a drop qualifies |
| --- | --- |
| Any drop | The price falls since the last check. |
| % drop from high | The price is at least the chosen percentage below its high. |
| $ drop from high | The price is at least the chosen amount below its high, in the store's currency. |
| At or below price | The price falls to or below your target. |
| Off | Disables that rule. The two general notification settings still apply to items. |

For target-only item alerts, turn off both general notification checkboxes and set the item's rule to **At or below price**. **Reset high** makes the current price the new reference for percentage and amount rules. It preserves the graph and lowest observed price.

### Why changing the quantity stays silent

The extension compares today's basket at current and previous unit prices, using the same quantities on both sides. Adding or removing products alone also stays silent.

For example, reducing the quantity from two at $10 each to one at $10 does not trigger a drop. If you then change to three units while the price falls to $9, the comparable total falls from $30 to $27. An **Any drop** cart rule will report the $3 saving.

## Read the graphs

- Hover to inspect a price and timestamp. Use Tab to focus the graph, then the arrow keys to step through observations. Home and End jump to the first and last readings in view.
- After more than a week of tracking, choose **7D**, **30D** or **All** for each item. Windows end at the latest reading. A step marks the check that first saw a new price.
- Each product keeps up to 512 readings. When prices stay flat, only the first and latest timestamps in that stretch are kept.
- Tracking covers one active cart. A successful nonempty check removes records for missing products. A successful check of another Amazon site starts a fresh cart to avoid mixing currencies. Failed or empty reads keep the prior data.

## Update an existing copy

Replace the files in the same extension folder, then click **Reload** on the Cart Price Watch card on your browser's Extensions page. Keep the existing installation to preserve its local settings and readings. Unpacked copies need manual updates.

Version 1.4.0 imports the dated low, most recent price change and successful check available from 1.3.0. Earlier prices without a timestamp cannot be reconstructed.

## Data and permissions

The extension saves cart items, observations, alert rules and check status in the current browser profile. It uses your existing Amazon session to request the cart. There is no separate account, analytics service or price tracking server.

| Access | Purpose |
| --- | --- |
| Storage | Keep prices, product details and preferences locally. |
| Alarms | Schedule checks every 15, 30, 60 or 180 minutes. |
| Notifications | Show desktop alerts that open the product or cart when clicked. |
| Offscreen document | Parse the fetched cart HTML locally using the browser's DOM parser. |
| Amazon sites and image hosts | Read supported carts and display product thumbnails in cards and alerts. |

## Troubleshooting

- **No prices appear** — Open the active cart in the same profile. Confirm you're signed in, complete any Amazon prompt and click **Check now**. Saved-for-later items are excluded from normal cart tracking.
- **No desktop alerts** — Check your browser and operating system notification settings. Verify the item rule and general alert options.
- **Unexpected price** — Confirm the price on Amazon before buying. The extension reads cart markup, which can vary by site and change over time.

Please remove personal details, cart contents and account information from any screenshots or reports you share in [Issues](https://github.com/Melthris/cart-price-watch/issues).

## Development

Run the regression tests from the project root with Node.js 20 or newer. The tests use simulated browser services and require no Amazon account.

```sh
node --test tests/background.test.js
```

| Files | Responsibility |
| --- | --- |
| `manifest.json` | Extension entry points, permissions and supported sites |
| `parse.js` and `content.js` | Extract active cart items and report them when the cart opens |
| `offscreen.html` and `offscreen.js` | Use the same parser for background checks |
| `background.js` | Schedule checks, store history, compare prices and deliver alerts |
| `popup.html`, `popup.css` and `popup.js` | Render the toolbar popup and update rules |
| `chart.js` | Draw the interactive SVG graphs from stored readings |

## Licence

Cart Price Watch is released under the [MIT licence](LICENSE). Copyright © 2026 Melthris.
