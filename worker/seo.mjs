// What search engines and link previews read (site audit F10): each public page names its address on the main host
// (a canonical link), the landing page's preview image is a full URL, and /sitemap.xml lists the pages meant to be
// found (with the date a page last changed, where that is known). The sign-in, trial, checkout and admin pages are left
// out; they carry "noindex" themselves.

import { ARTICLES, DOCS, LIST_UPDATED, pathOf } from './learn.mjs';

// the pages meant to be found, by path: the landing page, the demo, Help, the legal page, the reference pages (the
// methodology) and the Learn guides (worker/learn.mjs) with their list
export const PUBLIC_PAGES = ['/', '/demo', '/help', '/legal', ...DOCS.map(pathOf), '/learn', ...ARTICLES.map(pathOf)];
// when a page last changed, where that is known for certain (guides and reference pages carry their own date); the
// sitemap says so
export const LASTMOD = { '/learn': LIST_UPDATED, ...Object.fromEntries([...DOCS, ...ARTICLES].map(a => [pathOf(a), a.updated])) };

// the site's address: the main host when one is set (CANONICAL_HOST), otherwise the host asked
export function origin(canonical, url) { return 'https://' + (canonical || url.host); }

const esc = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// a page's head with its canonical link (and, where it has them, og:url and full-URL og:image / twitter:image).
// The inline scripts are not touched, so the page's CSP hashes stay valid.
export function withCanonical(html, base, path) {
  const href = base + path;
  let out = html.replace(/(<meta (?:property|name)="(?:og|twitter):image" content=")\/(?!\/)/g, (_, a) => a + base + '/');
  const tags = '\n<link rel="canonical" href="' + esc(href) + '">' + (/property="og:title"/.test(out) && !/property="og:url"/.test(out) ? '\n<meta property="og:url" content="' + esc(href) + '">' : '');
  return out.replace('<head>', () => '<head>' + tags);
}

export function sitemap(base) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    PUBLIC_PAGES.map(p => '  <url><loc>' + esc(base + p) + '</loc>' + (LASTMOD[p] ? '<lastmod>' + LASTMOD[p] + '</lastmod>' : '') + '</url>\n').join('') + '</urlset>\n';
}

// One group for every crawler (search engines and AI search alike): all pages, but not the API, apart from its public
// part, which the demo chart and Help's status line need to draw (a crawler that renders the page sees what a visitor
// sees). Allow comes first for crawlers that take the first matching rule; Google and Bing take the longest. The
// private API is protected by sign-in, not by this file, and every API answer carries X-Robots-Tag: noindex. Which
// AI crawlers may use the site for model training is the owner's decision (docs/ai-discovery/IMPLEMENTATION.md):
// until it is made, no crawler is named here, so none is singled out.
export function robots(base) {
  return 'User-agent: *\nAllow: /api/public/\nDisallow: /api/\n\nSitemap: ' + base + '/sitemap.xml\n';
}

// ---------------------------------------------------------------- structured data ----------------------------
// What the page is, in the shape search engines read (schema.org JSON-LD), added at build (web/tools/build_site.mjs):
// the landing page names the site and who runs it; Help lists its questions and answers, taken from its own
// <details> so the two never differ. A JSON-LD block is data, not a script: the browser never runs it, so the CSP's
// one-hash-per-page rule (worker/security.mjs counts only plain <script>) is not touched.
export const SITE_NAME = 'XAUUSD Terminal';

// a JSON-LD block; "<" is escaped so no text in it can close the tag
export const ldScript = data => '<script type="application/ld+json">' + JSON.stringify(data).replace(/</g, '\\u003c') + '</script>';

export function homeData(base, email) {
  return { '@context': 'https://schema.org', '@graph': [
    { '@type': 'Organization', '@id': base + '/#org', name: SITE_NAME, url: base + '/', logo: base + '/icons/icon-512.png', ...(email ? { email } : {}) },
    { '@type': 'WebSite', '@id': base + '/#website', name: SITE_NAME, url: base + '/', inLanguage: 'en', publisher: { '@id': base + '/#org' } }] };
}

// a guide or reference page (worker/learn.mjs): the article, who wrote and published it (the site's one organization,
// by the same @id as on the landing page), and where it sits (Home > Learn > guide, or Home > page)
export function articleData(base, a) {
  const p = pathOf(a), url = base + p, org = { '@type': 'Organization', '@id': base + '/#org', name: SITE_NAME, url: base + '/' };
  return { '@context': 'https://schema.org', '@graph': [
    { '@type': a.path ? 'TechArticle' : 'Article', '@id': url + '#article', headline: a.title, description: a.description, image: [base + a.image],
      datePublished: a.published, dateModified: a.updated, inLanguage: 'en', mainEntityOfPage: { '@type': 'WebPage', '@id': url },
      author: org, publisher: { ...org, logo: { '@type': 'ImageObject', url: base + '/icons/icon-512.png' } } },
    crumbs(base, a.path ? [[a.short, p]] : [['Learn', '/learn'], [a.short, p]])] };
}

// the product itself, with its plans as offers (from the admin's settings, at request time: worker/plans.mjs) and the
// free trial when it is offered. No rating or review: there are none to show.
export function appData(base, site, planPrice) {
  const plans = (site && site.plans) || [], pay = site && site.pay && site.pay.enabled;
  const offers = plans.map((p, i) => ({ p, i, price: planPrice(p) })).filter(x => x.price).map(({ p, i, price }) => ({ '@type': 'Offer', name: p.name, price,
    priceCurrency: 'USD', ...(p.period ? { description: p.period } : {}), url: pay && p.usd && p.days ? base + '/pay?plan=' + i : base + '/#pricing' }));
  if (site && site.trial) offers.push({ '@type': 'Offer', name: 'Free 1-day trial', price: '0', priceCurrency: 'USD', url: base + '/trial' });
  return { '@context': 'https://schema.org', '@type': 'WebApplication', '@id': base + '/#app', name: SITE_NAME, url: base + '/',
    applicationCategory: 'FinanceApplication', operatingSystem: 'Any (runs in a web browser)', inLanguage: 'en',
    description: 'A web-based analysis terminal for spot gold (XAU/USD): a live chart with support and resistance zones, market structure, order blocks, fair value gaps, estimated liquidity zones, a multi-timeframe technical score and rule-based setups. An analysis tool, not financial advice.',
    publisher: { '@id': base + '/#org' }, ...(offers.length ? { offers } : {}) };
}
// /llms.txt (the llmstxt.org format): what the site is and its public pages, in Markdown, built from the same lists as
// the sitemap so it never names a page that is not there. It describes; it gives AI assistants no instructions.
// price: the current prices in one line (worker/plans.mjs)
export function llms(base, price) {
  const link = (title, p, what) => '- [' + title + '](' + base + p + '): ' + what;
  return ['# ' + SITE_NAME, '',
    '> A web-based analysis terminal for spot gold (XAU/USD): a live chart with support and resistance zones, market structure (BOS and CHoCH), order blocks, fair value gaps, estimated liquidity zones, a multi-timeframe technical score and rule-based setups. An analysis tool: it places no trades and is not financial advice.', '',
    'Prices on the chart are spot XAU/USD mid prices in US dollars per troy ounce; a broker\'s prices and spread can differ. It runs in any modern browser on a phone or computer. The demo (recorded candles) needs no account; live prices need an account.', '',
    'Prices: ' + price, '',
    '## Product', '',
    link('Home', '/', 'what the terminal shows, plans and prices, questions and answers'),
    link('Demo', '/demo', 'the full chart on recorded candles, no sign-up'),
    ...DOCS.map(d => link(d.short, pathOf(d), d.description)),
    link('Help', '/help', 'access, payment, devices, alerts, views and the chart\'s panels'), '',
    '## Guides', '',
    link('Learn', '/learn', 'all guides'),
    ...ARTICLES.map(a => link(a.title, pathOf(a), a.description)), '',
    '## Policies', '',
    link('Terms, privacy, refunds and risk', '/legal', 'the service terms and the trading risk disclaimer'), ''].join('\n');
}

// the list of guides
export function learnListData(base, articles) {
  return { '@context': 'https://schema.org', '@graph': [
    { '@type': 'CollectionPage', '@id': base + '/learn', name: 'Learn to read the gold chart', url: base + '/learn', inLanguage: 'en',
      mainEntity: { '@type': 'ItemList', itemListElement: articles.map((a, i) => ({ '@type': 'ListItem', position: i + 1, url: base + '/learn/' + a.slug, name: a.title })) } },
    crumbs(base, [['Learn', '/learn']])] };
}
function crumbs(base, trail) {
  return { '@type': 'BreadcrumbList', itemListElement: [['Home', '/'], ...trail].map(([name, p], i) => ({ '@type': 'ListItem', position: i + 1, name, item: base + p })) };
}

// page text without its tags, entities read and spaces collapsed
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
export const plainText = html => String(html).replace(/<\/(p|li|div|h\d)>|<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')
  .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e.toLowerCase()] ?? m)
  .replace(/\s+/g, ' ').trim();

// Help's questions: each <details><summary>question</summary><div class="a">answer</div></details>
export function faqData(html) {
  const qs = [...String(html).matchAll(/<details><summary>([\s\S]*?)<\/summary><div class="a">([\s\S]*?)<\/div><\/details>/g)]
    .map(m => ({ '@type': 'Question', name: plainText(m[1]), acceptedAnswer: { '@type': 'Answer', text: plainText(m[2]) } }))
    .filter(q => q.name && q.acceptedAnswer.text);
  return qs.length ? { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: qs } : null;
}

// ---------------------------------------------------------------- IndexNow ----------------------------
// Bing, Yandex and the other IndexNow engines are told when a public page changes, instead of waiting for their
// crawler (Google does not take part; it reads the sitemap). The key is public by design: it is served at
// /<key>.txt, which is how the engines check the site sent the list. The Worker's quarter-hourly run compares each
// public page's file with what it last sent (D1 settings "indexnow") and sends only the pages that changed, so a
// deploy is announced once. Each address in INDEXNOW_APIS is tried in turn until one accepts; when none does, the
// send waits INDEXNOW_RETRY before it is tried again.
export const INDEXNOW_KEY = '5689609db7320677691f15cb59c554ee';
// the shared address first; Bing's own when it is refused (the shared one has answered a Worker with 429)
export const INDEXNOW_APIS = ['https://api.indexnow.org/indexnow', 'https://www.bing.com/indexnow'];
export const INDEXNOW_RETRY = 6 * 3600;
// each public page's file among the static assets (a guide is learn-<slug>.html, the list learn.html)
export const PAGE_FILES = { '/': 'home.html', '/demo': 'demo.html', '/help': 'help.html', '/legal': 'legal.html',
  ...Object.fromEntries(DOCS.map(d => [pathOf(d), d.slug + '.html'])), '/learn': 'learn.html',
  ...Object.fromEntries(ARTICLES.map(a => [pathOf(a), 'learn-' + a.slug + '.html'])) };

// what to do now: saved = { h: { path: hash }, retry: unix time or 0 } from the last run, hashes = this build's.
// A page sent before that is no longer public (a guide taken down) is sent too: the engines then find it gone (404)
// and drop it, instead of waiting to recrawl it.
export function indexNowPlan(saved, hashes, t) {
  const h = saved && typeof saved.h === 'object' && saved.h ? saved.h : {};
  const changed = PUBLIC_PAGES.filter(p => hashes[p] && hashes[p] !== h[p]);
  const removed = Object.keys(h).filter(p => /^\/[a-z0-9/-]*$/.test(p) && !PUBLIC_PAGES.includes(p));
  changed.push(...removed);
  if (!changed.length) return { send: null };
  if (saved && saved.retry > t) return { send: null, waiting: true };
  return { send: changed };
}

export function indexNowBody(base, paths) {
  return { host: new URL(base).host, key: INDEXNOW_KEY, keyLocation: base + '/' + INDEXNOW_KEY + '.txt', urlList: paths.map(p => base + p) };
}
