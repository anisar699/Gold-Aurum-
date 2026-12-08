# AI search discovery: implementation

What was built for search engines and AI assistants, why, and what is left to the owner. The scope is the lean
version agreed with the owner on 2026-12-08: the items in section 10 of [`BASELINE.md`](BASELINE.md). Everything else in the
specification is listed under [Deferred](#9-deferred) with its reason.

This one file covers the specification's implementation notes, crawler policy, content inventory and owner setup. The
test report and the acceptance matrix are in [`CODEX_AUDIT_HANDOFF.md`](CODEX_AUDIT_HANDOFF.md).

## 1. What changed, in short

| Area | Change |
|---|---|
| Crawling | robots.txt opens `/api/public/` (the demo's chart data) and keeps the rest of `/api/` closed. API answers, `/llms.txt` and the IndexNow key file carry `X-Robots-Tag: noindex`. |
| URLs | `/index.html` and trailing-slash copies of public pages redirect with 301 to the one address. |
| Prices | The Worker writes the plans, the line under the Plans heading and a "How much does it cost?" answer into the landing page's HTML. |
| Landing page | Two new questions first in the FAQ: "What is XAUUSD Terminal?" and "How much does it cost?". |
| Demo | A visually hidden `h1` naming the page (it had none). |
| Content | `/methodology` and four guides: how to use the terminal, gold liquidity zones, spot gold vs futures, CPI/jobs/Fed and gold. 10 guides in all. |
| Structured data | `WebApplication` with the live plans as offers on `/`; `TechArticle` on `/methodology`. |
| llms.txt | `/llms.txt`, built from the same page lists as the sitemap, with the current prices. |
| IndexNow | An off switch (`INDEXNOW_OFF`) and one more send for a page that stopped being public. |
| Navigation | Every footer links Methodology. |

No new package, no new service, no new tracker, no database change, no Cloudflare setting changed.

## 2. Decisions and reasons

1. **One robots.txt group for every crawler.**
   - A crawler named in its own group stops reading the `*` group, so a per-bot group could silently drop the `/api/` rule for that bot.
   - One group treats every search and AI crawler alike. The training-bot choice is left to the owner (section 4).
2. **Open `/api/public/`.**
   - The demo draws its chart from `/api/public/demo`. A crawler that renders pages (Googlebot does) got an empty chart while it was blocked.
   - These answers are public already, cached and rate-limited like before. They now carry `noindex`, so they are not listed as results.
3. **Prices written by the Worker, not the build.**
   - Prices live in the admin's settings and change without a deploy. Writing them per request keeps the HTML, the page's own script and the structured data in step.
   - The cards use the exact markup the page's script draws, so the script replaces them with identical content. A browser test compares the two.
4. **No price guessed in structured data.**
   - A plan becomes an `Offer` only if it has a USDT price or a plain `$N` price. Otherwise it is left out (`planPrice()` in `worker/plans.mjs`).
5. **The methodology at `/methodology`, not under `/learn`.**
   - It is a reference for the product, linked from every footer.
   - It uses the guides' layout and build, so it gets the same checks: no script, no `h1` of its own, links only to real guides, pictures with alt text.
6. **Guides only where the terminal's own rules give something specific to say.**
   - Each new guide ends with what the terminal does or does not do. It uses only rules taken from `web/xau-live.html`, and the Help text for the walk-through.
   - Liquidity is called an estimate everywhere. The CPI guide says the terminal has no economic calendar.
7. **`/llms.txt` kept small and descriptive.**
   - Google's page on AI features says Google Search does not use such files (section 4). It is kept because it costs nothing, is generated from the same lists as the sitemap, and some assistants read it.
   - It holds no instructions to AI systems.
8. **No new analytics.**
   - Cloudflare Web Analytics (cookieless) already counts page views and referrer hosts. The backend already counts trials, orders and partner attribution (admin Sales and Partners).
   - The specification asks to avoid redundant trackers. A second system would also need a consent review.
9. **IndexNow announces removals.**
   - The protocol's documentation says a submitted URL may be "added, updated, or deleted".
   - A page that leaves `PUBLIC_PAGES` is sent once more, so the engines recheck it and see the 404.
10. **The demo's `h1` is visually hidden.**
    - The chart is the page, and a visible heading would push it down on phones.
    - The text names what the page is. Nothing is hidden that a visitor would expect to see.

## 3. Files

| File | Change |
|---|---|
| `worker/seo.mjs` | `PUBLIC_PAGES` and `LASTMOD` include `DOCS`. New robots.txt. `articleData` gives `TechArticle` for reference pages. New `appData` (WebApplication) and `llms`. `indexNowPlan` adds removed pages. |
| `worker/plans.mjs` (new) | Plan cards, price answer and `fillHome` for the landing page. `planPrice` for offers. |
| `worker/index.mjs` | Redirects for `/index.html` and trailing slashes. Home is filled with prices and gets the WebApplication data. Routes for `/methodology` and `/llms.txt`. `X-Robots-Tag: noindex` on non-pages. `INDEXNOW_OFF`. |
| `worker/learn.mjs` | Four new `ARTICLES`. `DOCS` (the methodology), `docByPath`, `pathOf`. |
| `web/tools/learn_pages.mjs` | Builds `DOCS` pages. The breadcrumb leaves out Learn for them. The list page's intro names the new topics. |
| `web/tools/build_site.mjs` | Checks that the three price marks are in `home.html`. Adds the demo's hidden `h1`. |
| `web/home.html` | The two new questions, the price mark, the footer link. The plans script clears the server-written cards before drawing. |
| `web/help.html`, `web/legal.html`, `web/learn/layout.html` | Footer link to Methodology. The layout's table style can wrap long text (`.tbl.fit`). |
| `web/learn/methodology.html` and four guides (new) | The text. |
| `web/tests/worker.test.js`, `worker.dev.js`, `browser/site.js` | Tests (see the handoff). |
| `web/fonts/` (new), `wrangler.jsonc`, `worker/security.mjs`, `web/tools/build_site.mjs` | Follow-up for the desktop layout shift: the landing page's heading font (Barlow Condensed 700, SIL OFL 1.1) is self-hosted, preloaded and `font-display: optional`. `/fonts/*` is served straight from the assets with a one-year immutable cache. Details in `docs/SEO.md`. |
| `web/home.html`, `web/img/*.webp`, `web/notfound.html` (new), `worker/index.mjs`, `worker/plans.mjs`, `web/learn/*` | Visitor review 2026-12-08 (see `docs/SEO.md`): hero phone picture hidden over the demo frame on a computer; WebP pictures; branded 404 page for browsers; support address written into the HTML; FAQ answers aligned; guide tables use `tbl fit` and tighten under 400 px. Small follow-ups: 44 px footer tap targets on phones (`.flinks`), 3 guide cards on a phone, no Refer & Earn in the phone top bar, and "Unvalidated" links to `/methodology#setups` in the demo notice, the landing page's Setup analyzer card, Help and the chart's tags. |
| `docs/SEO.md`, `docs/ai-discovery/*` | Documentation. |

## 4. Crawler policy

### 4.1 What the providers say (official pages, read 2026-12-08)

| Provider | Token | Purpose | robots.txt | Source |
|---|---|---|---|---|
| OpenAI | `OAI-SearchBot` | ChatGPT search results | Disallowing it keeps the site out of ChatGPT search answers | [developers.openai.com/api/docs/bots](https://developers.openai.com/api/docs/bots) (redirect from platform.openai.com/docs/bots); IPs: openai.com/searchbot.json |
| OpenAI | `ChatGPT-User` | Fetches a page a user asked about | "robots.txt rules may not apply" | same; openai.com/chatgpt-user.json |
| OpenAI | `GPTBot` | Training of foundation models | Disallowing it asks that content not be used for training | same; openai.com/gptbot.json |
| Anthropic | `Claude-SearchBot` | Search result quality | Honours robots.txt | [support.claude.com article 8896518](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler); IPs: claude.com/crawling/bots.json |
| Anthropic | `Claude-User` | Fetches for a user's question | Honours robots.txt | same |
| Anthropic | `ClaudeBot` | Training | Honours robots.txt | same |
| Perplexity | `PerplexityBot` | Perplexity search results; "not used to crawl content for AI foundation models" | Recommended to allow | [docs.perplexity.ai/guides/bots](https://docs.perplexity.ai/guides/bots); IPs: perplexity.ai/perplexitybot.json |
| Perplexity | `Perplexity-User` | Fetches for a user's question | "generally ignores robots.txt rules" | same; perplexity.ai/perplexity-user.json |
| Google | `Googlebot` | Google Search | Always obeys robots.txt | [Google common crawlers](https://developers.google.com/search/docs/crawling-indexing/google-common-crawlers); IP ranges and reverse DNS there |
| Google | `Google-Extended` | A robots.txt token only, no crawler of its own. It controls the use of crawled content for Google's AI models, not crawling for Search. | token | same |
| Microsoft | `bingbot` | Bing search | not re-read: Bing's help page did not render for the fetcher | [Bing Webmaster help](https://www.bing.com/webmasters/help/which-crawlers-does-bing-use-8c184ec0) |

[Google's AI features page](https://developers.google.com/search/docs/appearance/ai-features) (read the same day) says:

- To appear in AI Overviews and AI Mode, a page must be indexed and eligible for a snippet in Google Search.
- No special markup, AI text file or Markdown is needed, and Google Search ignores `llms.txt`.

So for Google, the ordinary work (crawlable pages, real text, canonical URLs) is what counts.

### 4.2 The policy in force

```
User-agent: *
Allow: /api/public/
Disallow: /api/

Sitemap: https://xauusdterminal.com/sitemap.xml
```

- **Search and user fetchers** (Googlebot, bingbot, OAI-SearchBot, ChatGPT-User, Claude-SearchBot, Claude-User, PerplexityBot, Perplexity-User): allowed on every public page.
- **Training crawlers** (GPTBot, ClaudeBot, Google-Extended): allowed today, as they were before this work. Nothing was changed for them without the owner (section 8, item 1).
- **Private parts:** robots.txt does not protect them. They are protected by the session check: the chart's data, the admin and accounts need a signed-in session, and the admin a role and an email code. Sign-in, trial, checkout and Refer & Earn carry `noindex`.
- **Cloudflare:** read-only check on 2026-12-08. Bot Fight Mode, "Block AI bots", AI crawl controls and managed robots.txt are all off. There are no custom WAF or rate-limit rules. Nothing was changed. Public pages get no JavaScript challenge (Turnstile runs only on the trial sign-up, the checkout and the contact form on Help, inside the page).
- **Not verified:** real crawler traffic from the providers' own addresses. Cloudflare's AI Crawl Control and Security Analytics show it in the dashboard. A request with a crawler's user-agent string only shows that the string itself is not blocked.

## 5. Content inventory

| Route | Search intent it answers | Status | Review needed |
|---|---|---|---|
| `/` | "XAUUSD Terminal", what it is, price, how to try it | live, prices now in HTML | owner: product claims |
| `/demo` | try the chart without signing up | live, `h1` added | none |
| `/methodology` | how the levels, zones, score and setups are worked out; data and limits | **new** | owner: check the data and update-time facts |
| `/help` | access, payment, devices, alerts, views | live | none |
| `/legal` | terms, privacy, refunds, risk | live | owner/legal (unchanged) |
| `/learn` | gold chart guides | live, 10 guides | none |
| `/learn/how-to-use-xauusd-terminal` | how to use the terminal; gold chart walk-through | **new** | none (from Help) |
| `/learn/gold-liquidity-zones` | gold liquidity zones, stop pools, estimated vs real | **new** | none |
| `/learn/spot-gold-vs-gold-futures` | spot vs futures, GC, basis, tick volume | **new** | none |
| `/learn/cpi-jobs-report-fed-and-gold` | CPI, NFP and FOMC times in UTC, PKT, IST and GST; why gold reacts | **new** | owner: check the times each spring and autumn |
| `/learn/gold-market-hours` | gold market hours in local times | live | none |
| `/learn/support-and-resistance` | gold support and resistance | live | none |
| `/learn/order-blocks-and-fair-value-gaps` | order blocks and FVG in gold | live | none |
| `/learn/liquidity-sweeps-bos-choch` | sweeps, equal highs and lows, BOS, CHoCH | live | none |
| `/learn/multi-timeframe-analysis` | multi-timeframe analysis, technical score | live | none |
| `/learn/cot-report-gold` | COT report for gold | live | none |
| `/llms.txt` | a summary for AI tools (not a page) | **new**, `noindex` | none |

Each new guide was written from the chart's code (`web/xau-live.html`) and the Help text. Outside facts are stated with
"usually" or "often" where they vary. These are the CME contract sizes, the BLS and Fed release times, and how
the US clock changes move them. The CPI guide links the official BLS and Fed calendars instead of copying dates.

## 6. Data and rights

- **Prices on the chart:** a commercial real-time feed, shown only to signed-in accounts and in the recorded demo. Its name is kept out of public pages, as before.
- **COT:** CFTC public data.
- **The new pages** show no live prices. A public live-price page, a public price API or daily analysis pages would redistribute feed data. They wait for the owner to confirm the feed's terms allow it (section 8).

## 7. Measurement (no new tracker)

### 7.1 Where to look

| What | Where |
|---|---|
| Page views, visits, referrer hosts, countries, pages | Cloudflare dashboard → Analytics & Logs → Web Analytics (cookieless, already on). Filter by path to see the guides and `/methodology`. |
| AI assistant referrals | Same, Referers: look for `chatgpt.com`, `perplexity.ai`, `gemini.google.com`, `claude.ai`, `copilot.microsoft.com` and their subdomains. Many assistants send no referrer, so these counts are a floor, not a total. |
| Search impressions, clicks, queries, indexed pages | Google Search Console (verified) and Bing Webmaster Tools (not set up yet). |
| Trials, paid orders, partner codes | The admin's Sales and Partners panels (existing backend counts). |
| Crawler requests and status codes | Cloudflare dashboard → AI Crawl Control / Security Analytics. |
| IndexNow | The cron's log line `indexnow` in the admin's history. |

Nothing new is collected. Web Analytics keeps no cookies and no personal data, so no consent banner is added.

### 7.2 AI visibility query set

Repeat the same queries every 2–4 weeks and keep the results in a sheet. Columns:

- date and time (UTC)
- tool and whether web search was on
- country or locale if shown
- the exact query
- whether XAUUSD Terminal is **mentioned**
- whether it is **cited** with a clickable link, and the URL
- other products named

Use a new chat each time, signed out where possible. Write "no access" rather than guessing. A mention after a branded
query says nothing about non-branded ones.

Tools: ChatGPT (search on), Perplexity, Google (AI Overview / AI Mode), Gemini, Microsoft Copilot, Claude (web search on).

Branded:

1. What is XAUUSD Terminal?
2. Is xauusdterminal.com any good?
3. How much does XAUUSD Terminal cost?

Non-branded:

4. Best web-based chart for trading gold (XAUUSD)
5. Gold chart with liquidity zones and order blocks
6. Free XAUUSD demo chart with support and resistance
7. How do I find liquidity zones on the gold chart?
8. What is a liquidity sweep in gold trading?
9. Order blocks and fair value gaps in gold explained
10. Support and resistance for XAUUSD: how to draw them
11. Multi-timeframe analysis for gold
12. Smart money concepts (SMC) tool for gold
13. Spot gold vs gold futures: what is the difference?
14. Is there real liquidation data for spot gold?
15. Gold market hours in Pakistan time
16. When is US CPI released and how does it move gold?
17. How to read the COT report for gold
18. Gold trading alerts on phone for support and resistance levels
19. TradingView alternative for gold analysis
20. XAUUSD analysis tool with alerts and a mobile app

The first round was not run from this session (no access to those assistants). Section 7 of
[`BASELINE.md`](BASELINE.md) records one search engine on 4 queries before the change: the site appeared for none.

### 7.3 What to expect

Nothing here guarantees indexing, ranking or citations. A new domain usually takes weeks to months to be crawled and
ranked. Mentions by others (forums, reviews, directories, videos) are what most often make assistants name a product,
and they cannot be built from the code.

## 8. Owner actions

Only the owner can do these:

1. **Training crawlers.** Decide whether GPTBot, ClaudeBot and Google-Extended may use the site's text for training. Today they may (unchanged).
   - Refusing does not affect Google Search, ChatGPT search, Claude search or Perplexity.
   - To refuse, add the lines below to the `robots()` text in `worker/seo.mjs`. A group naming a bot replaces the `*` group for that bot, so the `/` rule covers the API too.
     ```
     User-agent: GPTBot
     User-agent: ClaudeBot
     User-agent: Google-Extended
     Disallow: /
     ```
2. **Google Search Console** (verified, sitemap submitted):
   - Use URL Inspection → Request indexing for `/methodology` and the four new guides.
   - Check Pages each week.
   - Check "Search generative AI features" inclusion for the site, which Google's AI features page names as required.
3. **Bing Webmaster Tools:** add the site (import from Search Console is quickest) and submit the sitemap. Bing feeds Copilot and other assistants, and shows AI citation data where available.
4. **Feed rights:** confirm in writing whether the price feed's terms allow showing its prices publicly. A public price page, a public API or daily analysis pages wait for this.
5. **About page and identity:** the business name, who runs it, where, and how to reach a person. Assistants and searchers look for this, and it should not be invented.
6. **Social profiles and mentions:** official accounts (X, YouTube, LinkedIn), honest listings in product directories, and answers in trading communities that disclose the affiliation. No bought links or fake reviews.
7. **The query set:** run section 7.2 now for a dated starting point, then repeat it.
8. **IndexNow off switch, if ever needed:** add `"INDEXNOW_OFF": "1"` to `vars` in `wrangler.jsonc` and push. Remove it to turn it back on.

## 9. Deferred

| Item | Why deferred |
|---|---|
| Live gold price page, daily analysis pages | feed rights (owner action 4); thin daily pages could also hurt more than help |
| Public read-only API, MCP server | feed rights and a separate approval; the specification marks them as separate milestones |
| Economic calendar | needs a licensed data source; the CPI guide links the official calendars instead |
| About page | needs the owner's real details (owner action 5) |
| Competitor comparison page | needs fair, checked facts about other products; risky to write from outside |
| Training-bot policy | owner decision (owner action 1) |
| Other languages | English only, by the owner's choice |
| New analytics events (demo start, CTA clicks) | the existing counts cover sign-ups and sales; adding events needs a consent review |

## 10. Rollback

There is no database or settings change, so a rollback is a code rollback.

- **Everything:** `git revert <commit>` on the branch and push. Workers Builds deploys the previous code. The Cloudflare dashboard also has Workers → aurum-xau-live → Deployments → Rollback for an instant switch.
- **IndexNow only:** set `INDEXNOW_OFF` (owner action 8).
- **robots.txt only:** change the string in `robots()` in `worker/seo.mjs`.
- **Prices in the HTML only:** in `worker/index.mjs`, return the home page without `Plans.fillHome`. The page's script still draws the plans as before.
- **The IndexNow state row** (D1 `settings`, `indexnow`) keeps its format. An older Worker reads it unchanged.
