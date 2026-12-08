# AI search discovery: baseline (Phase 0)

The state of xauusdterminal.com before the AI search discovery work. Each finding is marked:

- **Verified:** measured, with the evidence named.
- **Assumption:** reasoned, not measured.
- **Not checked:** out of reach (no access), with the reason.

Probe time: 2026-12-08 13:20 UTC, from the build sandbox (a US address), with plain HTTP requests and headless Chromium.

## 1. Architecture (verified from the repository)

| Part | What it is |
|---|---|
| Hosting | One Cloudflare Worker (`worker/index.mjs`, `wrangler.jsonc`). Workers Free plan. Domain `xauusdterminal.com` on a Cloudflare Free zone. |
| Pages | Static HTML in `web/`, built to `dist/` by `web/tools/build_site.mjs`. Every request runs the Worker first, which checks the session and serves the page from the assets. Pictures, icons, the manifest, the service worker and the offline page are served as plain static assets. |
| Rendering | Server-sent HTML. Public pages carry their text in the HTML. The chart (`app.html`, `demo.html`) draws in the browser. |
| Data | D1 database (accounts, sessions, orders, settings, candle history). A Durable Object signs other devices out. Two cron schedules: every 15 minutes (candles, payments, watchdog, IndexNow, demo snapshot) and every minute (push alerts). |
| Price feed | Spot XAU/USD from a commercial feed. Signed-in browsers connect to it directly. The Worker stores closed candles in D1 for 7 timeframes (1m to 1D). The public demo replays stored candles and has no feed address in it. |
| Other data | The CFTC Commitments of Traders report (public, weekly). The market brief is written by AI from the chart's own numbers and checked against them. |
| Security | A per-page CSP with a hash for each inline script, plus hardening headers. Sessions use cookies. Turnstile protects sign-up, checkout and contact. The admin needs a sign-in code by email. |
| Analytics | Cloudflare Web Analytics (cookieless), auto-injected for browsers. No other tracker. |

## 2. Public and private routes (verified: live probe)

| Route | Status | Index policy |
|---|---|---|
| `/` | 200 | indexable, canonical `/` |
| `/demo` | 200 | indexable (an app page, no `h1`) |
| `/help`, `/legal` | 200 | indexable |
| `/learn`, `/learn/<6 guides>` | 200 | indexable |
| `/login`, `/trial`, `/pay`, `/refer` | 200 | `noindex` meta |
| `/admin` | 302 to `/login?next=/admin` | private |
| `/api/session` | 401 | private |
| `/api/public/status` | 200 | public JSON |
| `/robots.txt` | 200, `text/plain`, cached 1 h | |
| `/sitemap.xml` | 200, 11 URLs | |
| `/nope`, `/app`, `/llms.txt` | 404 | |
| `/index.html` | **200, a copy of `/`** (canonical points to `/`) | duplicate URL |
| `/learn/` | 301 to `/learn` | |
| `/terms` | 301 to `/legal#terms` | |
| `http://…/`, `https://www.…` | 301 to `https://xauusdterminal.com` | |
| `/?utm_source=x` | 200, canonical `/` | |

## 3. Crawlers and bot protection (verified)

- **robots.txt** (live): `User-agent: *` / `Disallow: /api/` / the sitemap line. One group, so every crawler is treated alike.
- **Cloudflare bot settings** (read with the API, read-only):
  - Bot Fight Mode off. "Block AI bots" off. Content and crawler protection off.
  - AI training, AI search and AI user controls all `disabled` (not blocking).
  - Managed robots.txt off: Cloudflare adds nothing to the site's robots.txt.
- **WAF:** no custom firewall rules and no rate-limit rules. Only Cloudflare's managed Free ruleset, normalization and DDoS rulesets. Security level `medium`, Browser Integrity Check on.
- **User-agent check:** requests sent with the user-agent strings of Googlebot, bingbot, OAI-SearchBot, ChatGPT-User, GPTBot, PerplexityBot, Perplexity-User, ClaudeBot, Claude-SearchBot, Claude-User, CCBot and Bytespider all got 200 on `/`, `/learn` and `/robots.txt`. This shows only that the user-agent string itself is not blocked. It does not prove what the real crawlers, from their own addresses, receive.
- **Not checked:** real crawler logs. Cloudflare's AI Crawl Control and Security Analytics show them in the dashboard. They were not read here.

## 4. Metadata (verified: live raw HTML)

| Page | Title | `h1` | Description | `lang` | Robots |
|---|---|---|---|---|---|
| `/` | XAUUSD Terminal · Live gold chart and analysis | 1 | yes | en | indexable |
| `/demo` | Demo · recorded candles · XAUUSD Terminal | **0** | yes | en | indexable |
| `/help` | Help & Support · XAUUSD Terminal | 1 | yes | en | indexable |
| `/legal` | Terms, Privacy, Refunds and Risk · XAUUSD Terminal | 1 | yes | en | indexable |
| `/learn` and guides | own titles | 1 | yes | en | indexable |

Structured data (JSON-LD) already present:

- `/`: Organization and WebSite
- `/help`: FAQPage
- guides: Article and BreadcrumbList
- `/learn`: CollectionPage

## 5. Content without JavaScript (verified)

- The landing page has about 920 words of text in its raw HTML.
- **The plans and prices are not in the raw HTML.** They come from the admin's settings in a meta tag and are drawn by the page's script. A reader that does not run JavaScript cannot answer "how much does it cost". Live plans at the probe: Monthly $10, 3 Months $27, Yearly $90, paid in USDT (TRC20 or BEP20), plus a free 1-day trial.
- `/demo` is the chart app. Its raw HTML has a title and description but little text.
- There is no page that explains, in one place, the data, calculations, update times and limits (a methodology page). The rules are spread over six guides and Help.

## 6. Traffic (verified: Cloudflare Web Analytics, 7 days to 2026-12-08 13:30 UTC)

- **Volume:** 793 page loads, 446 visits.
- **Referrers:**
  - direct (no referrer): 442 visits
  - Google: 2 visits
  - no AI assistant referrers at all
- **Countries (page loads):**
  - US: 495. This likely includes this project's own automated browser checks, which run from US addresses; they cannot be separated here.
  - Pakistan: 276
  - others: 3 or fewer each
- **Pages (page loads):**
  - `/`: 401
  - `/demo`: 234
  - `/login`: 43
  - `/pay`: 24
  - `/help`: 21
  - `/learn` pages: 3–4 each (published the same day)

Organic search traffic is close to zero. That is expected for a new domain.

## 7. Search visibility (verified, small sample)

One web search engine (this session's search tool, US) was asked 4 queries on 2026-12-08:

| Query | xauusdterminal.com in the results? |
|---|---|
| `XAUUSD Terminal` | no (TradingView scripts, broker pages) |
| `xauusdterminal.com` | no |
| `gold XAUUSD liquidity zones chart tool` | no (TradingView scripts) |
| `gold trading terminal support resistance order blocks XAUUSD` | no (TradingView ideas) |

This is one engine and four queries, not a measurement of ChatGPT, Perplexity, Gemini or Copilot. Those were not checked, because this session has no access to them.

- **Google Search Console:** the owner verified the domain (DNS TXT record) and submitted the sitemap on 2026-12-08; it was read successfully. Index coverage is not readable from here.
- **IndexNow:**
  - The first send from the Worker got 429; a manual send got 202.
  - The Worker retries from about 17:45 UTC, now with 11 pages.
- **Bing Webmaster Tools:** not set up.

## 8. Rights and claims (verified from code and pages; rights are an assumption)

- **Feed name:** the price feed's name is kept out of the public demo on purpose (the build refuses it).
  - **Not known:** whether the feed's terms allow showing its prices publicly. A public price page or public price API waits for the owner to confirm this (owner action).
- **CFTC data:** the COT report is US government data, published for public use.
- **Truthful labels:**
  - Liquidity is called "estimated" or "potential" on the public pages.
  - The leverage layer is labelled "Hypothetical leverage levels · scenario, not data".
  - No page claims real liquidation data, an order book, or promised results.
- **About page:** none exists. Its content needs the owner's real business details.
- **Official social profiles:** none known.

## 9. Risks found

1. Prices hidden from readers that do not run JavaScript.
2. `/index.html` serves a second copy of the home page (a canonical link limits the harm).
3. No methodology page.
4. `/demo` has no `h1`.
5. robots.txt blocks all of `/api/`. That includes `/api/public/`, which the demo needs to draw its chart, so a crawler that renders the page sees an empty chart.
6. JSON API answers carry no `X-Robots-Tag: noindex`.
7. IndexNow has no switch to turn it off, and does not report pages that are removed.

## 10. Plan (the lean version agreed with the owner)

1. **Crawl and URL hygiene:**
   - robots.txt allows `/api/public/` for rendering.
   - API answers get `X-Robots-Tag: noindex`.
   - `/index.html` and trailing-slash copies redirect with 301.
   - The demo gets an `h1`.
   - IndexNow gets an off switch and reports removed pages.
2. **Prices in the HTML:**
   - The Worker writes the plans into the landing page itself.
   - The landing page FAQ gets "What is XAUUSD Terminal?" and "How much does it cost?".
3. **Content:**
   - `/methodology` page.
   - Four new guides: liquidity zones (estimated vs real), spot gold vs futures, how to use the terminal, and CPI, jobs reports and Fed decisions.
4. **Structured data and llms.txt:**
   - A WebApplication entry with the live plans as offers.
   - A small `/llms.txt` built from the same page list as the sitemap.
5. **Measurement:**
   - Keep Cloudflare Web Analytics; no new tracker.
   - A fixed list of test queries for the owner to repeat.
6. **Deferred** (owner decision or licence needed):
   - live price page, daily analysis pages, economic calendar
   - public API, MCP server
   - About page, competitor comparison
   - the training-bot policy
