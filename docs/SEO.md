# Search engines

How xauusdterminal.com is made findable, and what the owner does by hand. The AI search work (baseline, decisions,
crawler policy, owner tasks and the audit handoff) is in [`docs/ai-discovery/`](ai-discovery/).

## Pages meant to be found

`/`, `/demo`, `/help`, `/legal`, `/methodology`, `/learn` and each guide at `/learn/<slug>` (`PUBLIC_PAGES` in `worker/seo.mjs`).

- Each one has a canonical link on the main host (`CANONICAL_HOST`).
- `http://` and `www.` redirect to `https://xauusdterminal.com` with a 301.
- **One address per page:** `/index.html` and a page address with a trailing slash (`/help/`, `/learn/`, `/learn/<slug>/`) redirect to the page's own address with a 301, keeping the query. Other unknown addresses are 404.
- `/sitemap.xml` lists exactly these pages. The guides and `/methodology` carry `<lastmod>`, the date each last changed; `/learn` carries the newest guide's.
- **robots.txt:** one group for every crawler. It closes `/api/` except `/api/public/` (the demo draws its chart from `/api/public/demo`, so a crawler that renders the page needs it) and names the sitemap. Whether to refuse AI training crawlers is the owner's decision (see `docs/ai-discovery/IMPLEMENTATION.md`).
- **Not pages:** every `/api/` answer, `/llms.txt` and the IndexNow key file carry `X-Robots-Tag: noindex`, so they are never listed as search results.
- Sign-in, trial, checkout, Refer & Earn and admin carry `noindex` themselves. They are not blocked in robots.txt, because a blocked page's `noindex` is never read.

## Prices in the page

The landing page's plans come from the admin's settings. The Worker writes them into the page's HTML for each request
(`worker/plans.mjs`): the plan cards, the line under the Plans heading and the answer to "How much does it cost?" in
the questions. So a reader that runs no JavaScript (a crawler, an AI assistant fetching the page) sees the same prices
as a visitor. The page's script then draws the same cards in their place, with the same markup, so nothing moves.

- **The marks:** `PLANS_MARK`, `SUB_MARK` and `PRICE_MARK` in `worker/plans.mjs` are exact strings in `web/home.html`. The build stops if one is missing.
- **When prices change:** nothing to do. The admin's settings are read on each request (cached for a minute).

## Learn (the guides)

Guides to reading the gold chart, written for search: market hours, how to use the terminal, support and resistance, order blocks and fair value gaps, sweeps and BOS/CHoCH, liquidity zones (estimated versus real), multi-timeframe analysis and the technical score, spot gold versus futures, CPI, jobs reports and the Fed, and the COT report.

**Reference pages** use the same layout and build at their own address: `DOCS` in `worker/learn.mjs`, today only `/methodology` (`web/learn/methodology.html`). It explains the data, update times, every rule on the chart, how setups are validated, and the limits. Every footer links it. When a rule in `web/xau-live.html` changes, change the methodology too, with its `updated` date.

- **The list:** `ARTICLES` in `worker/learn.mjs`. Each entry has its slug, title, short name (for the breadcrumb), description, dates and picture.
- **The text:** `web/learn/<slug>.html`, the article body only. It opens with `<p class="lead">` and starts at `h2`, because the layout gives the title.
- **The build:** `web/tools/learn_pages.mjs` wraps each body in `web/learn/layout.html` as `dist/learn-<slug>.html`, and writes the list as `dist/learn.html`. It also adds the guide cards to the landing page in place of its `<!--LEARN-->` marker.
- **What the build refuses:** a script, a style or event handler, an `h1`, no opening paragraph, a link to a guide that does not exist, and a picture that is not in `web/img` or has no alt text.
- **No scripts:** the pages run none, so their CSP allows no inline script.
- **Accuracy:** each guide ends with the exact rules the chart uses (`web/xau-live.html`). When such a rule changes, change the guide that describes it and its `updated` date. That date goes into the sitemap, the page and its structured data, and IndexNow announces the changed file.

**Adding a guide:**

1. Write `web/learn/<slug>.html`.
2. Add its entry to `ARTICLES`, with its picture in `web/img`.
3. Rebuild. The route, sitemap, IndexNow, list page, landing page cards and "More guides" links follow from the entry.

## Fonts and layout shift (CLS)

The landing page's big heading ("Read gold like a professional.") is set in Barlow Condensed 700. It fits on **one line** in that font and wraps onto **two lines** in any fallback font, so a late font swap moved the whole page down or up by about 73 px (desktop CLS 0.224; Google counts over 0.1 as "needs improvement").

- **The file:** `web/fonts/barlow-condensed-700-v13.woff2` (latin subset, 22 KB, the same file Google Fonts serves) with its licence `web/fonts/OFL.txt` (SIL Open Font License 1.1, which allows self-hosting). It is served by the static assets, not the Worker (`!/fonts/*` in `run_worker_first`), with `Cache-Control: public, max-age=31536000, immutable` from `dist/_headers`. Its name carries a version: change the name when the file changes.
- **The rule:** `@font-face` in `web/home.html` with `font-display: optional`, plus `<link rel="preload" as="font" crossorigin>` in the head. With `optional`, the browser never swaps after first paint: the font is either ready for the first paint (preload, same origin) or the fallback is kept for that view and the font is used on the next one. No swap, no shift.
- **The trade-off:** a first-time visitor on a slow connection can see the fallback face in the heading for that one view, with the page already at its final size. The font is cached for a year, so every later view has it.
- **What stays on Google Fonts:** Inter and JetBrains Mono (body text and numbers) keep loading from `fonts.googleapis.com` with `display=swap`. They do not change any line count, so they cause no shift. The page's CSP still allows `fonts.gstatic.com` for them; only pages that link Google Fonts get it.
- **Tests:** `web/tests/worker.test.js` (preload, `@font-face`, file is a real woff2, no Barlow in the Google URL, CSP), `web/tests/worker.dev.js` (served 200 from assets, immutable, `nosniff`, 404 for unknown files and `..`), and `web/tests/browser/site.js` (CLS under 0.02 with the font arriving at once and 400 ms late, one-line heading when the font is ready, fallback kept when it is late).
- **If the heading text changes:** check it still fits one line in Barlow at the desktop size (it was 785 px in an 820 px box). If it no longer fits, the heading wraps in both fonts, which also means no shift.

## Visitor review fixes (2026-12-08)

A walk through the live site as a first-time visitor (desktop and phone) found six things that were fixed together:

- **Hero picture covered the demo.** On a computer the landing page loads the live demo in a frame; the phone screenshot, positioned over the frame's corner, hid about 213 px of it and showed an old price. The phone picture is now hidden (`display: none`) under `(min-width: 900px) and (pointer: fine)`, the same condition the page script uses to load the frame, so it is not downloaded there either. On phones and tablets (coarse pointer) the poster keeps the phone picture.
- **Unknown addresses.** A browser (`Accept: text/html`) now gets a branded page, `web/notfound.html`, with status 404, `noindex`, no script, its own CSP and links to home, demo, guides, help and the trial. Any other client still gets the plain text `Not found`. The file is called `notfound.html`, not `404.html`, so the static-assets 404 convention does not take it over; asking for `/notfound.html` itself also returns the 404 page. API paths are unchanged (JSON).
- **Guide tables on phones.** Tables use `class="tbl fit"` (text wraps, nothing scrolls sideways at 390 and 360 px; only a 320 px screen still scrolls two tables inside their box). The modifier is called `fit` because `wrap` is the page container class (max-width and side padding), which a table must not pick up.
- **Page weight.** The four chart pictures on the landing page are also built as WebP (about 382 KB in all instead of about 825 KB). They are `<picture>` elements with the JPG as the fallback; the JPGs stay for the share image (`og:image`) and old browsers. The first picture is eager with `fetchpriority="high"`, the rest lazy. To change a picture, re-export both files with the same name (WebP: Pillow, quality 78). The test fails if a WebP is missing, larger than its JPG, or not named in `home.html`.
- **FAQ answers agree.** "How do I get access?" names what the trial form asks for (username, password, email, a short security check) and "How do I contact you?" says replies come within 12 hours, as Help does.
- **Support address in the HTML.** The Worker writes the address into the footer and the contact answer (marks `<span id="footMail">` and `<span id="faqMail">` in `home.html`, filled by `fillHome` in `worker/plans.mjs`, escaped; nothing when the admin has set none). A reader that runs no script, such as a crawler or an AI assistant fetching the page, now sees it. The page script redraws the same address in place, never a second copy.
- **Small follow-ups (same review, later the same day):** (1) footer links are tap targets of about 44 px on phones: the link line carries class `flinks` and a `max-width: 600px` rule makes each link `inline-block` with padding and an equal negative margin (so the text does not move) and a 44 px line height (so neighbouring rows do not overlap); the rule is repeated in each page's own style block (home, help, legal, the guide layout, not-found, checkout, Refer & Earn). (2) The landing page shows 3 guide cards plus "All guides" on a phone (CSS `nth-child(n+4)` under 600 px); every card stays in the HTML and tablets and computers show all of them. (3) The phone top bar keeps the name, Help and Sign in; "Refer & Earn" is not in it (it is the note under the trial box and the footer link; the computer top bar keeps it). (4) "Unvalidated" leads to how setups are tested (`/methodology#setups`, new tab, `rel="noopener"`) wherever a reader meets it: the demo notice (`web/demo-boot.js`, both the long and the short form), the Setup analyzer card on the landing page, Help's "What do Validated and Unvalidated mean?" answer, and, in the signed-in chart, the Validated/Unvalidated tags and the caption under the setups. Guide and methodology headings keep 80 px of room above them when linked to (`scroll-margin-top` in `web/learn/layout.html`): the page settles a little after the smooth jump, and with 16 px the heading ended 34 px above the screen on a computer.
- **LIVE over RECORDED (9 Dec).** The hero's top badge said "Live XAU/USD" directly above a preview labelled "Recorded preview", so one of the two looked untrue. The badge now reads "Live chart in the full Terminal" (`home.html`, class `eyebrow`); the preview keeps its "Recorded preview" label. Checked in `worker.test.js`. Same day the methodology gained "Market regime and the LBMA gold fix" (`/methodology#regime`; its `updated` date and sitemap lastmod are 2026-12-09) and Help an entry for both: see `docs/CHART_REGIME_AND_FIX.md`.
- **Chart patterns and trend lines (9 Dec).** The methodology gained `/methodology#patterns` ("Chart patterns and trend lines", between the regime section and the score) and Help an entry for both layers; the methodology's `updated` date and the sitemap lastmod are 2026-12-09. See `docs/CHART_PATTERNS.md`.
- **Tests:** unit (`worker.test.js`: mail marks, FAQ wording, table class, not-found page), dev server (`worker.dev.js`: WebP served as `image/webp`, 404 page for a browser and plain text otherwise, address in the raw HTML), browser (`browser/site.js`: nothing covers the demo corner on a computer, the phone keeps its picture, WebP in use, tables do not scroll at 390 and 360 px, the 404 page on a phone and a computer).

## Structured data (JSON-LD)

`web/tools/build_site.mjs` adds one `<script type="application/ld+json">` block to these pages at build:

- **Landing page:** `Organization` (name, URL, logo, support email) and `WebSite`. The Worker adds a second block per request: `WebApplication` with the current plans as `Offer`s (a plan without a dollar price is left out rather than guessed) and the free trial.
- **`/methodology`:** `TechArticle` and a `BreadcrumbList` (Home > Methodology).
- **Help:** `FAQPage`, built from Help's own `<details>` questions, so it always matches the page.
- **Each guide:** `Article` (headline, description, picture, dates, publisher) and a `BreadcrumbList` (Home > Learn > guide).
- **`/learn`:** `CollectionPage` with an `ItemList` of the guides, and its `BreadcrumbList`.

A JSON-LD block is data, not a script. The browser never runs it, so the CSP (one hash per page for the single plain `<script>`) is unchanged. `"<"` inside it is escaped, so no text can close the tag.

Google shows FAQ rich results only for a few government and health sites. The FAQ data still tells search engines what Help answers.

## /llms.txt

A short Markdown file in the llmstxt.org format: what the product is, the current prices and a link to every public page with its description (`llms()` in `worker/seo.mjs`). It is built from the same lists as the sitemap, so it never names a page that is not there. It gives no instructions to AI assistants. Google says its search ignores such files; it is kept because it is small and costs nothing to keep accurate.

## IndexNow (Bing, Yandex and others)

Bing, Yandex and the other IndexNow engines are told when a public page changes. Google does not take part; it reads the sitemap.

- **The key:** `INDEXNOW_KEY` in `worker/seo.mjs`. It is public by design and served at `/<key>.txt`, where the engines check that the site sent the list.
- **When it sends:** each quarter-hourly cron run hashes the public pages' files (guides included) and compares them with the last send (D1 `settings`, key `indexnow`). It sends only the pages that changed, so a deploy is announced once.
- **Removed pages:** a page that was sent before and is no longer public is sent once more, so the engines recheck it and find it gone.
- **Off switch:** `INDEXNOW_OFF = "1"` in `wrangler.jsonc` `vars` stops it: nothing is sent or saved, and the log says `off (INDEXNOW_OFF)`.
- **Price changes are not sent:** the hash is of the built file, not of the prices the Worker writes in.
- **Where it sends:** `api.indexnow.org` first. If that refuses, it tries Bing's own `www.bing.com/indexnow` (the shared address once answered the Worker with 429).
- **When both refuse:** it waits 6 hours (`INDEXNOW_RETRY`) before trying again.
- **Where to see it:** the run's log line (`history`) shows `indexnow`: `sent (…)`, `up to date`, `waiting` or `refused (…)`, with each address's answer.
- **Copies:** one without `CANONICAL_HOST` sends nothing. `INDEXNOW_URL` (comma-separated) replaces the engines' addresses in tests.

## Google Search Console (done by hand)

- **Property:** a Domain property for `xauusdterminal.com`. It is verified by the `google-site-verification` TXT record in Cloudflare DNS.
- **Sitemap:** submitted as the full URL `https://xauusdterminal.com/sitemap.xml`. A Domain property does not take a bare `sitemap.xml`.
- **New page or big change:** URL Inspection, then Request indexing.
- **Each week or so:** check Pages (indexed or not, and why).

Bing Webmaster Tools can import the property from Search Console. It is optional, since IndexNow already tells Bing about changes.
