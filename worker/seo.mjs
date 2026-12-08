// What search engines and link previews read (site audit F10): each public page names its address on the main host
// (a canonical link), the landing page's preview image is a full URL, and /sitemap.xml lists the pages meant to be
// found (with the date a page last changed, where that is known). The sign-in, trial, checkout and admin pages are left
// out; they carry "noindex" themselves.

import { ARTICLES, LIST_UPDATED } from './learn.mjs';

// the pages meant to be found, by path: the landing page, the demo, Help, the legal page, and the Learn guides
// (worker/learn.mjs) with their list
export const PUBLIC_PAGES = ['/', '/demo', '/help', '/legal', '/learn', ...ARTICLES.map(a => '/learn/' + a.slug)];
// when a page last changed, where that is known for certain (the guides carry their own date); the sitemap says so
export const LASTMOD = { '/learn': LIST_UPDATED, ...Object.fromEntries(ARTICLES.map(a => ['/learn/' + a.slug, a.updated])) };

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

// crawlers may read every page but the API; the sitemap is named here
export function robots(base) {
  return 'User-agent: *\nDisallow: /api/\n\nSitemap: ' + base + '/sitemap.xml\n';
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

// a guide (worker/learn.mjs): the article, who wrote and published it, and where it sits (Home > Learn > guide)
export function articleData(base, a) {
  const url = base + '/learn/' + a.slug, org = { '@type': 'Organization', name: SITE_NAME, url: base + '/' };
  return { '@context': 'https://schema.org', '@graph': [
    { '@type': 'Article', '@id': url + '#article', headline: a.title, description: a.description, image: [base + a.image],
      datePublished: a.published, dateModified: a.updated, inLanguage: 'en', mainEntityOfPage: { '@type': 'WebPage', '@id': url },
      author: org, publisher: { ...org, logo: { '@type': 'ImageObject', url: base + '/icons/icon-512.png' } } },
    crumbs(base, [['Learn', '/learn'], [a.short, '/learn/' + a.slug]])] };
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
export const PAGE_FILES = { '/': 'home.html', '/demo': 'demo.html', '/help': 'help.html', '/legal': 'legal.html', '/learn': 'learn.html',
  ...Object.fromEntries(ARTICLES.map(a => ['/learn/' + a.slug, 'learn-' + a.slug + '.html'])) };

// what to do now: saved = { h: { path: hash }, retry: unix time or 0 } from the last run, hashes = this build's
export function indexNowPlan(saved, hashes, t) {
  const h = saved && typeof saved.h === 'object' && saved.h ? saved.h : {};
  const changed = PUBLIC_PAGES.filter(p => hashes[p] && hashes[p] !== h[p]);
  if (!changed.length) return { send: null };
  if (saved && saved.retry > t) return { send: null, waiting: true };
  return { send: changed };
}

export function indexNowBody(base, paths) {
  return { host: new URL(base).host, key: INDEXNOW_KEY, keyLocation: base + '/' + INDEXNOW_KEY + '.txt', urlList: paths.map(p => base + p) };
}
