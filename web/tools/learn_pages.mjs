// The Learn pages (worker/learn.mjs): each guide's body (web/learn/<slug>.html) wrapped in web/learn/layout.html with
// its title, date, reading time, a link to the demo and trial, the other guides and its structured data; the list
// page; and the guide cards on the landing page. Used by web/tools/build_site.mjs; the checks stop the build when a
// guide is malformed, links to a guide that does not exist or shows a picture that is not in web/img.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { ARTICLES, DOCS, pathOf } from '../../worker/learn.mjs';
import { ldScript, plainText, articleData, learnListData } from '../../worker/seo.mjs';

const esc = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const longDate = d => { const [y, m, dd] = d.split('-').map(Number); return dd + ' ' + MONTHS[m - 1] + ' ' + y; };
// about 220 words a minute, at least one
export const readMinutes = html => Math.max(1, Math.round(plainText(html).split(' ').length / 220));

// what is wrong with a guide's body, if anything (an empty list when it is fine)
export function problems(body, root) {
  const out = [];
  if (/<script|<style|\son\w+=|javascript:/i.test(body)) out.push('no scripts, styles or event handlers in a guide');
  if (/<h1[\s>]/i.test(body)) out.push('the layout gives the title (h1); a guide starts at h2');
  if (!/^\s*<p class="lead">/.test(body)) out.push('a guide opens with <p class="lead">');
  for (const m of body.matchAll(/href="\/learn\/([^"#]*)/g)) if (!ARTICLES.some(a => a.slug === m[1])) out.push('link to a guide that does not exist: /learn/' + m[1]);
  for (const m of body.matchAll(/src="([^"]*)"/g)) if (!/^\/img\/[a-z0-9-]{1,40}\.(jpg|png|webp)$/.test(m[1]) || !existsSync(join(root, 'web', m[1]))) out.push('picture not in web/img: ' + m[1]);
  for (const m of body.matchAll(/<img\b[^>]*>/g)) if (!/\salt="[^"]+"/.test(m[0])) out.push('picture without alt text: ' + m[0].slice(0, 60));
  return out;
}

function fill(layout, v) {
  return layout.replace(/\{\{([A-Z]+)\}\}/g, (m, k) => { if (!(k in v)) throw new Error('learn layout: no value for ' + k); return v[k]; });
}
// the structured data goes at the end of <head>
const withLd = (html, data) => html.replace('</head>', () => ldScript(data) + '\n</head>');

// a guide (Home › Learn › guide) or a reference page such as the methodology (Home › page)
export function articlePage(layout, a, body, base) {
  const others = ARTICLES.filter(o => o.slug !== a.slug);
  const content = '<nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a> › ' + (a.path ? '' : '<a href="/learn">Learn</a> › ') + '<span>' + esc(a.short) + '</span></nav>\n' +
    '<article>\n<h1>' + esc(a.title) + '</h1>\n' +
    '<p class="upd">Updated <time datetime="' + a.updated + '">' + longDate(a.updated) + '</time> · ' + readMinutes(body) + ' min read</p>\n' +
    body.trim() + '\n' +
    '<aside class="cta"><h2>See it on the chart</h2><p>XAUUSD Terminal draws all of this on a live gold chart, on every timeframe from 1 minute to 1 day.</p>' +
    '<div class="btns"><a class="btn" href="/demo">Open the free demo</a><a class="btn ghost" href="/trial">Start a free 1-day trial</a></div></aside>\n' +
    '<p class="risk">This guide is general education, not financial advice. Trading gold and other leveraged products carries a high risk of loss. ' +
    'See the <a href="/legal#risk">risk disclaimer</a>.</p>\n</article>\n' +
    '<section class="more" aria-label="More guides"><h2>More guides</h2><ul>' +
    others.map(o => '<li><a href="' + pathOf(o) + '">' + esc(o.title) + '</a></li>').join('') + '</ul></section>';
  return withLd(fill(layout, { TITLE: esc(a.title), DESC: esc(a.description), OGTYPE: 'article', IMAGE: esc(a.image), CONTENT: content }), articleData(base, a));
}

export function listPage(layout, bodies, base) {
  const content = '<nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a> › <span>Learn</span></nav>\n' +
    '<h1>Learn to read the gold chart</h1>\n' +
    '<p class="lead">Short guides to the ideas behind gold (XAU/USD) chart analysis: market hours, support and resistance, ' +
    'order blocks, liquidity, timeframes, spot versus futures, US news and fund positioning, and a walk through the terminal. ' +
    'Each one ends with the exact rules XAUUSD Terminal uses, so you know what the chart is showing you.</p>\n<div class="cards">' +
    ARTICLES.map((a, i) => '<a class="card" href="/learn/' + a.slug + '"><img src="' + esc(a.image) + '" alt=""' + (i > 1 ? ' loading="lazy"' : '') + '>' +
      '<div><h2>' + esc(a.title) + '</h2><p>' + esc(a.description) + '</p><small>' + readMinutes(bodies[a.slug]) + ' min read · updated ' + longDate(a.updated) + '</small></div></a>').join('') +
    '</div>\n<p class="risk">General education, not financial advice. Trading gold and other leveraged products carries a high risk of loss.</p>';
  return withLd(fill(layout, { TITLE: 'Learn to read the gold chart', DESC: 'Free guides to gold (XAU/USD) chart analysis: market hours, support and resistance, order blocks and fair value gaps, liquidity sweeps, multi-timeframe analysis and the COT report.',
    OGTYPE: 'website', IMAGE: '/img/learn-order-blocks.jpg', CONTENT: content }), learnListData(base, ARTICLES));
}

// the landing page's "Learn" section, in place of its <!--LEARN--> marker
export function homeCards() {
  return '<section id="learn">\n  <div class="wrap">\n    <h2>Learn to read the gold chart</h2>\n' +
    '    <p class="sub">Free guides to the ideas behind the chart, each with the exact rules the Terminal uses.</p>\n' +
    '    <div class="grid3 guides">' + ARTICLES.map(a => '<a class="card" href="/learn/' + a.slug + '"><h3>' + esc(a.title) + '</h3><p>' + esc(a.description) + '</p></a>').join('') + '</div>\n' +
    '    <p class="note" style="margin-top:16px"><a href="/learn">All guides</a></p>\n  </div>\n</section>';
}

// every Learn page by file name, from the repository's web/learn
export function buildLearn(root, base) {
  const layout = readFileSync(join(root, 'web', 'learn', 'layout.html'), 'utf8'), bodies = {}, files = {};
  for (const a of ARTICLES) {
    const body = readFileSync(join(root, 'web', 'learn', a.slug + '.html'), 'utf8'), bad = problems(body, root);
    if (bad.length) throw new Error('learn/' + a.slug + '.html: ' + bad.join('; '));
    if (!existsSync(join(root, 'web', a.image))) throw new Error('learn: ' + a.slug + ' picture missing: ' + a.image);
    bodies[a.slug] = body;
    files['learn-' + a.slug + '.html'] = articlePage(layout, a, body, base);
  }
  files['learn.html'] = listPage(layout, bodies, base);
  for (const d of DOCS) {
    if (ARTICLES.some(a => a.slug === d.slug)) throw new Error('learn: ' + d.slug + ' is both a guide and a reference page');
    const body = readFileSync(join(root, 'web', 'learn', d.slug + '.html'), 'utf8'), bad = problems(body, root);
    if (bad.length) throw new Error('learn/' + d.slug + '.html: ' + bad.join('; '));
    if (!existsSync(join(root, 'web', d.image))) throw new Error('learn: ' + d.slug + ' picture missing: ' + d.image);
    files[d.slug + '.html'] = articlePage(layout, d, body, base);
  }
  return files;
}
