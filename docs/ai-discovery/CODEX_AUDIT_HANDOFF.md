# AI search discovery: audit handoff

For an independent review of the AI search discovery work. Background is in [`BASELINE.md`](BASELINE.md), and the decisions,
crawler policy, content inventory, owner tasks and rollback are in [`IMPLEMENTATION.md`](IMPLEMENTATION.md).

- **Branch:** `ccr-05b9fa79-o8s8br` (Cloudflare Workers Builds deploys each push).
- **Commits:** `53b711d` (code, content, tests, docs) and a docs-only follow-up that records the live checks (sections 4 and 5). Review with `git show 53b711d --stat`.
- **Status words:** PASS = tested, with the evidence named. FAIL = tested and wrong. BLOCKED = needs something this session cannot reach. DEFERRED = left out on purpose, with the reason. External results (indexing, citations) are never marked PASS because code exists.

## 1. Acceptance matrix

| ID | Criterion | Status | Evidence |
|---|---|---|---|
| T01 | robots.txt and sitemap valid, reachable, canonical | PASS | Unit: exact robots text; sitemap XML header and URL list on the main host. Dev server: both 200 with the right type. Live: section 4. |
| T02 | Public pages 200 with real text in raw HTML and working links | PASS | Dev server: every guide, `/learn`, `/methodology` 200 with canonical and structured data. Browser: each Learn page and the methodology load with no errors, no broken picture, one `h1`, fit 390 px. Build: `problems()` refuses links to missing guides. Prices: the browser loads `/` with its script removed and finds the plan, price and both new questions. |
| T03 | Private resources stay protected, absent from the sitemap | PASS | No access rule changed. The existing dev-server suite (accounts, sessions, admin role and code, payments, Refer & Earn) passed in full. Unit: the sitemap names no sign-in, trial, checkout, admin or app address. Only `/api/public/` was opened in robots.txt, and those answers were public already. |
| T04 | Crawler policy correct; no blanket WAF challenge | PASS (config), BLOCKED (real crawler traffic) | Providers' pages read 2026-12-08 (IMPLEMENTATION 4.1). Cloudflare zone settings read with the API (BASELINE 3): no bot blocking, no custom rules. Crawler user-agent strings get 200 (BASELINE 3). Real crawler logs are in the dashboard (AI Crawl Control), not read. |
| T05 | Titles, descriptions, H1, canonicals, robots meta, language consistent | PASS | Unit: every built Learn page and the methodology have one `h1`, title, description of 60+ characters, preview tags. Titles are 20–90 and descriptions 80–200 characters (checked). Browser: the demo now has exactly one `h1`. Dev server: `/index.html` and trailing slashes 301 to one address; `X-Robots-Tag` only on non-pages. |
| T06 | Sitemap has only canonical, indexable pages; no stale routes | PASS | Unit and dev server: the sitemap equals `PUBLIC_PAGES` in order, with `lastmod` from each page's `updated` date (not the build time). `PAGE_FILES` keys equal `PUBLIC_PAGES`. |
| T07 | Structured data valid, truthful, matching visible content | PASS (rules), owner check advised | Unit: the WebApplication offers equal the plans with a dollar price, plus the trial, and a plan without one is left out. The methodology is a TechArticle with its breadcrumb. JSON-LD can't close its tag. Dev server: the live HTML's offers match the admin's plan. Not run: Google's Rich Results Test (owner: paste `/` and `/methodology`). |
| T08 | Public market information shows correct instrument, source, freshness, outage states | PASS (no new live data) | No public live price was added. The methodology and the how-to guide describe the status signs as `tickStatus()` in `web/xau-live.html` sets them (Live, Delayed, Waiting, Reconnecting/Offline, Market closed). The existing stream and demo tests cover the states. |
| T09 | Terminal, charts, mobile, login, billing, admin not regressed | PASS | Full `npm test` (16 suites) and `npm run worker-dev` (wrangler dev): results in section 3. |
| T10 | Performance/accessibility not materially worse | PASS | Section 5: before/after LCP, CLS, load time, within run-to-run noise. Contrast check (axe) on Learn pages passing. One older problem found (desktop CLS 0.224 on `/`) and fixed in a follow-up change by self-hosting the heading font (section 5). |
| T11 | Analytics accurate, consent-aware, privacy-safe | PASS (no change) | No tracker added (IMPLEMENTATION 2.8). Cloudflare Web Analytics is cookieless. Nothing new is collected. |
| T12 | IndexNow deduplicates, retries safely, has a kill switch | PASS (code), external acceptance not claimed | Unit: send only changed pages; nothing for an unchanged build; wait after a refusal; removed pages sent once; bad saved keys ignored. Dev server: one send across cron runs, the first engine refusing (429) and the next taking it. `INDEXNOW_OFF` returns before any read or send (`worker/index.mjs`, `indexNow`). An engine's 200/202 means received, not indexed. |
| T13 | Public API licensed, documented, rate-limited | DEFERRED | Feed rights not confirmed (IMPLEMENTATION 8.4, 9). |
| T14 | MCP | DEFERRED | Not approved; separate milestone. |
| T15 | No secrets, fake reviews, fabricated features, unsupported data | PASS | Diff scanned for keys, tokens and passwords: none (the IndexNow key is public by design). No reviews or ratings in structured data. Liquidity is called estimated and leverage levels hypothetical. The CPI guide says the terminal has no calendar. Guides were written from the chart's code and Help. |
| T16 | Webmaster tools setup documented; actual verification recorded | PASS (Google), BLOCKED (Bing) | Search Console verified by DNS and the sitemap submitted (BASELINE 7). Bing Webmaster Tools needs the owner's account (IMPLEMENTATION 8.3). |
| T17 | AI visibility baseline reproducible, limits reported | PARTIAL | A 20-query set with a recording template (IMPLEMENTATION 7.2). One engine, 4 queries recorded before the change (BASELINE 7). ChatGPT, Perplexity, Gemini, Copilot and Claude not run: no access from this session. No result invented. |
| T18 | Reversible and documented | PASS | IMPLEMENTATION 10: revert, dashboard rollback, per-part switches. No D1 schema or settings change. |

## 2. Risk areas for review

1. **`fillHome` and the page's script must draw the same cards.**
   - If `plansHtml` (`worker/plans.mjs`) and the plans part of the script in `web/home.html` drift apart, a visitor sees the cards change as the script runs.
   - The browser test compares the script's result with `plansHtml` exactly. Change both together.
2. **The trailing-slash redirect** applies only to paths in `PUBLIC_PAGES`. Other paths with a slash keep their old answer (`/login/` is not redirected; a test checks it).
3. **`/api/public/` in robots.txt.**
   - It lets crawlers fetch the demo data and status. Both are cached (30 min and 1 min) and were already public.
   - If a private route is ever added under `/api/public/`, it would be crawlable. It must be protected by the session check anyway.
4. **Removed-page IndexNow sends** use the saved hashes' keys. A key is used only if it looks like a path (`^/[a-z0-9/-]*$`).
5. **Facts that age:**
   - US release times in the CPI guide shift with daylight saving. The guide gives both seasons.
   - The methodology restates chart rules. When `web/xau-live.html` changes a rule, the methodology and its `updated` date must change too (noted in `docs/SEO.md`).
6. **`llms.txt` carries the prices.** It is built per request from the same settings, so it cannot disagree with the page, but it is cached for an hour.

## 3. Tests

Run from `web/tests`:

```
npm test            # all 16 suites, about 10–15 minutes
npm run worker-dev  # the Worker under wrangler dev with D1, cron and stand-in engines
```

Results on 2026-12-08, before the push of `53b711d`:

| Run | Result |
|---|---|
| `npm test` | exit 0. The 16 suites: 15 print ALL PASSED, and the marking audit prints `ISSUES (0)`. |
| `npm run worker-dev` | ALL PASSED |
| `node worker.test.js`, again after the last text edit to the methodology | ALL PASSED |

New and changed checks, by file:

- **`worker.test.js`:**
  - sitemap URL list and `lastmod` count (now with `/methodology`);
  - robots text;
  - slug, title and description rules for guides and reference pages;
  - `docByPath`;
  - methodology TechArticle and breadcrumb, and the built methodology page;
  - IndexNow removed pages;
  - `PAGE_FILES` for reference pages;
  - `plansHtml` (escaping, pay links, most-popular tag, email links), `priceAnswer`, `fillHome` round trip, `planPrice`;
  - `appData` offers;
  - `llms` content.
- **`worker.dev.js`:**
  - landing page HTML with the plan card (a `$&` in the price kept), USDT line, price answer and WebApplication offers;
  - `/methodology`;
  - redirects for `/index.html?ref=x` and trailing slashes, and `/login/` not redirected;
  - `/llms.txt` type, content and `noindex`;
  - `noindex` on `/api/public/status`, and none on robots.txt or pages;
  - IndexNow sends `/methodology` with the rest.
- **`browser/site.js`:**
  - the script's cards equal the server's;
  - the no-JavaScript landing page has the plan, price and the two questions;
  - the demo `h1`;
  - the methodology under its CSP with the guides.

## 4. Live checks after deploy

`53b711d` was live 70 seconds after the push (2026-12-08, about 13:48 UTC). Checked from the build sandbox.

**Raw HTTP (curl):**

| Check | Result |
|---|---|
| `/robots.txt` | 200 `text/plain`; `User-agent: *`, `Allow: /api/public/`, `Disallow: /api/`, the sitemap line |
| `/sitemap.xml` | 16 URLs: `/`, `/demo`, `/help`, `/legal`, `/methodology`, `/learn` and the 10 guides |
| `/llms.txt` | 200 `text/plain`, `X-Robots-Tag: noindex`, 16 links, `Prices: Monthly: $10 per month. 3 Months: $27 every 3 months. Yearly: $90 per year. Paid in USDT on TRC20 or BEP20. A free 1-day trial needs no payment.` |
| `/` raw HTML | three plan cards ($10, $27, $90); the same sentence in `#faqPrice`; one `WebApplication` block whose offers are the three plans (USD, `/pay?plan=0..2`) and the trial (0, `/trial`) |
| Redirects | `/index.html` → 301 `/`; `/index.html?a=1` → 301 `/?a=1`; `/help/`, `/learn/`, `/methodology/`, `/learn/gold-market-hours/` → 301 without the slash; `/login/` and `/nope` → 404 |
| `X-Robots-Tag` | `noindex` on `/api/public/status`, `/api/session`, `/llms.txt`; none on `/`, `/methodology`, `/robots.txt`, `/sitemap.xml` |
| New pages | `/methodology` and the four guides 200, one `h1`, canonical on the main host; `/demo` now has one `h1` |
| Crawler user-agent strings | Googlebot, bingbot, OAI-SearchBot, ChatGPT-User, GPTBot, PerplexityBot, Perplexity-User, ClaudeBot, Claude-SearchBot and Claude-User get 200 on `/methodology` and `/llms.txt`. This tests the string only, not real crawler access. |

**Headless Chromium:**

- `/` at 390 px and 1366 px: three plan cards after the script ran, no duplicates, no console or CSP errors, no broken picture, no sideways scroll.
- `/methodology`, the four new guides, `/learn` and `/demo` at 390 px: no console or CSP errors, no broken picture, no sideways scroll.

**Not checked (external):** whether Google, Bing or any assistant has crawled, indexed or cited the new pages. This
takes days to weeks and is the owner's to watch (IMPLEMENTATION 7 and 8).

## 5. Performance, before and after

Method:

- Headless Chromium from the build sandbox against production.
- A 390×844 phone window and a 1366×900 desktop window, no throttling.
- The median of 3 loads.
- LCP and CLS from the browser's own performance entries; load = `loadEventEnd`.

These are lab numbers from one place, not field data.

Before (2026-12-08, the code at `0c9214c`):

| View | Page | LCP ms | CLS | Load ms |
|---|---|---|---|---|
| phone | `/` | 1232 | 0 | 1311 |
| phone | `/learn/support-and-resistance` | 324 | 0 | 550 |
| phone | `/help` | 576 | 0 | 727 |
| desktop | `/` | 440 | 0.224 | 887 |
| desktop | `/learn/support-and-resistance` | 428 | 0.014 | 654 |
| desktop | `/help` | 364 | 0.004 | 516 |

After (2026-12-08, `53b711d`, same method):

| View | Page | LCP ms | CLS | Load ms |
|---|---|---|---|---|
| phone | `/` | 416 | 0 | 690 |
| phone | `/learn/support-and-resistance` | 344 | 0 | 474 |
| phone | `/help` | 564 | 0 | 694 |
| desktop | `/` | 652 | 0.224 | 1149 |
| desktop | `/learn/support-and-resistance` | 296 | 0.014 | 544 |
| desktop | `/help` | 388 | 0.004 | 491 |

The differences go both ways. They are within the run-to-run spread of a network test from one place: the phone `/`
LCP fell by 800 ms, and the desktop `/` rose by 200 ms. CLS is unchanged on every page.

**An older problem, not caused by this change:** desktop `/` has CLS 0.224 both before and after. Google counts
over 0.1 as "needs improvement".

- The browser's layout-shift entry, at about 590 ms, shows the hero text moving up about 75 px and the demo frame growing.
- That pattern fits the web font replacing the fallback font in the large heading, which then wraps onto fewer lines.
- It was not fixed in the change above, because font loading is a separate change. It was fixed in the follow-up below.

**Follow-up: the font fix.** Cause confirmed by measuring the heading's lines: "Read gold like a professional." is one line in Barlow Condensed 700 (text 785 px in an 820 px box at 72 px) and two lines in any fallback font, from 1920 px down to 900 px wide. So a late font swap moved the page by about 73 px.

- **Change:** Barlow Condensed 700 is now served from the site itself (`web/fonts/barlow-condensed-700-v13.woff2`, 22 KB, with its SIL OFL 1.1 licence beside it), preloaded, with `font-display: optional`. The browser never swaps after first paint, so nothing moves. Inter and JetBrains Mono stay on Google Fonts with `swap`; they do not change a line count. How and why: `docs/SEO.md`, "Fonts and layout shift".
- **Side effects:** `/fonts/*` is a new public static path (like `/img`), with a one-year immutable cache and `nosniff`. The home page's CSP is unchanged (`font-src 'self'` plus Google's font host, only on pages that link Google Fonts). The sign-in page's CSP now says `font-src 'self' https://fonts.gstatic.com` instead of `'self'` alone, because it also links Google Fonts.
- **Trade-off:** with `optional`, a first-time visitor on a slow connection keeps the fallback face in the heading for that one view (the page is already at its final size, so no shift). Every later view has the cached font.
- **Local measurement** (a harness serving the built page, the font delayed by 0, 400 and 1500 ms, no Inter on the machine so the fallback is real): old behaviour CLS 0.218 at 0 and 400 ms, and 0.218 on the first view at 1500 ms; new behaviour CLS 0 in all three, one line when the font was ready, the fallback kept (two lines, no shift) when it was late.
- **Live measurement** (production, 2026-12-08, after `1b56e36` deployed; same method as the tables above): desktop `/` CLS **0** (was 0.224), LCP 352 ms, load 889 ms; phone `/` CLS 0, LCP 404 ms. The other pages are unchanged (desktop `/learn/support-and-resistance` 0.014, `/help` 0.004). Ten more desktop loads of `/` (five first visits with an empty cache, each followed by a reload): CLS 0 in all ten, no console or CSP errors. The heading was one line in nine of them; in one first visit the font missed the first paint, so the fallback stayed (two lines, CLS 0) and the reload had the font. Served font: 200, `font/woff2`, 22,444 bytes, byte-identical to the repository file, `cache-control: public, max-age=31536000, immutable`, `nosniff`; home and sign-in CSP `font-src 'self' https://fonts.gstatic.com`.
- **Tests added:** unit (preload, `@font-face`, real woff2, CSP), dev server (served from assets, immutable, 404 for unknown files and `..`), browser (CLS under 0.02 with the font at once and 400 ms late).

**Follow-up: visitor review fixes (2026-12-08).** A first-time-visitor walk found six site problems; all are fixed (details in `docs/SEO.md`, "Visitor review fixes"). Relevant to discovery: the support email is now in the HTML a crawler or AI assistant fetches (footer and "How do I contact you?"), not only drawn by script; the FAQ answers agree with Help and the trial form (12-hour replies; username, password, email, security check); unknown addresses give a branded 404 page for browsers and plain `Not found` for other clients (status 404 either way, `noindex`, so nothing new is indexed). The landing page pictures also ship as WebP (about 382 KB instead of about 825 KB for the four chart pictures), the hero phone picture no longer covers the demo frame on a computer, and guide tables no longer scroll sideways on a 390 or 360 px phone. No change to robots, sitemap, structured data or crawler policy.

Raw sizes (uncompressed HTML):

| Page | Before | After | Why |
|---|---|---|---|
| `/` | 31,581 | 36,784 | the plan cards, the price answer, the WebApplication block and two questions |
| `/help` | 58,562 | 58,604 | footer link |
| `/learn` | 12,319 | 14,965 | four more guide cards |
| `/learn/support-and-resistance` | 18,072 | 18,720 | four more "More guides" links, footer link |

Before the change, `/methodology`, `/llms.txt` and `/help/` were 404, and `/index.html` was 200 (a duplicate).

## 6. How to reproduce

```
curl -sS -D - https://xauusdterminal.com/robots.txt
curl -sS -D - https://xauusdterminal.com/sitemap.xml -o /dev/null
curl -sS https://xauusdterminal.com/ | grep -o '<p id="faqPrice">[^<]*'
curl -sS https://xauusdterminal.com/ | grep -c '"@type":"WebApplication"'
curl -sS -D - https://xauusdterminal.com/llms.txt
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://xauusdterminal.com/index.html
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://xauusdterminal.com/help/
curl -sS -D - https://xauusdterminal.com/api/public/status -o /dev/null | grep -i x-robots-tag
```

A request with a crawler's user-agent string shows only how that string is handled, not what the real crawler receives.
