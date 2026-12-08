# Search engines

How xauusdterminal.com is made findable, and what the owner does by hand.

## Pages meant to be found

`/`, `/demo`, `/help`, `/legal`, `/learn` and each guide at `/learn/<slug>` (`PUBLIC_PAGES` in `worker/seo.mjs`).

- Each one has a canonical link on the main host (`CANONICAL_HOST`).
- `http://` and `www.` redirect to `https://xauusdterminal.com` with a 301.
- `/sitemap.xml` lists exactly these pages. The guides carry `<lastmod>`, the date each last changed; `/learn` carries the newest of them. `/robots.txt` names the sitemap and keeps crawlers out of `/api/` only.
- Sign-in, trial, checkout, Refer & Earn and admin carry `noindex` themselves. They are not blocked in robots.txt, because a blocked page's `noindex` is never read.

## Learn (the guides)

Guides to reading the gold chart, written for search: market hours, support and resistance, order blocks and fair value gaps, sweeps and BOS/CHoCH, multi-timeframe analysis and the technical score, and the COT report.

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

## Structured data (JSON-LD)

`web/tools/build_site.mjs` adds one `<script type="application/ld+json">` block to these pages at build:

- **Landing page:** `Organization` (name, URL, logo, support email) and `WebSite`.
- **Help:** `FAQPage`, built from Help's own `<details>` questions, so it always matches the page.
- **Each guide:** `Article` (headline, description, picture, dates, publisher) and a `BreadcrumbList` (Home > Learn > guide).
- **`/learn`:** `CollectionPage` with an `ItemList` of the guides, and its `BreadcrumbList`.

A JSON-LD block is data, not a script. The browser never runs it, so the CSP (one hash per page for the single plain `<script>`) is unchanged. `"<"` inside it is escaped, so no text can close the tag.

Google shows FAQ rich results only for a few government and health sites. The FAQ data still tells search engines what Help answers.

## IndexNow (Bing, Yandex and others)

Bing, Yandex and the other IndexNow engines are told when a public page changes. Google does not take part; it reads the sitemap.

- **The key:** `INDEXNOW_KEY` in `worker/seo.mjs`. It is public by design and served at `/<key>.txt`, where the engines check that the site sent the list.
- **When it sends:** each quarter-hourly cron run hashes the public pages' files (guides included) and compares them with the last send (D1 `settings`, key `indexnow`). It sends only the pages that changed, so a deploy is announced once.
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
