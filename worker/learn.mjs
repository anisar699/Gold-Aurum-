// Learn: guides to reading the gold chart, at /learn (the list) and /learn/<slug> (one guide each). Each guide's
// text is web/learn/<slug>.html (the article body only); web/tools/build_site.mjs wraps it in web/learn/layout.html
// as dist/learn-<slug>.html and writes the list as dist/learn.html. The pages are public, in the sitemap (with the
// date each guide last changed) and announced to the IndexNow engines when their file changes (worker/seo.mjs).
//
// Each guide explains a part of the chart in general terms and then the exact rule XAUUSD Terminal uses for it, taken
// from web/xau-live.html: when a rule there changes, the guide that describes it changes too (and its "updated" date).
// None of them gives a trade call.

// newest first on the list page. image: the guide's picture (link previews and its structured data)
export const ARTICLES = [
  { slug: 'gold-market-hours', title: 'Gold (XAU/USD) market hours, sessions and the daily break',
    short: 'Gold market hours',
    description: 'When gold trades in UTC, Pakistan, India and Dubai time: the weekly open and close, the daily break, the Asia, London and New York sessions, and how daylight saving moves them.',
    published: '2026-12-08', updated: '2026-12-08', image: '/img/learn-sessions.jpg' },
  { slug: 'how-to-use-xauusd-terminal', title: 'How to use XAUUSD Terminal: a walk through the gold chart',
    short: 'How to use the terminal',
    description: 'Open the demo or a trial, check the status sign, pick a timeframe and a view, tap a line to see what it is, read the analysis tabs and set alerts that reach you when the app is closed.',
    published: '2026-12-08', updated: '2026-12-08', image: '/img/chart-desktop.jpg' },
  { slug: 'support-and-resistance', title: 'Support and resistance on the gold chart: how to find levels that matter',
    short: 'Support and resistance',
    description: 'Why support and resistance are zones, how to find them from swing highs and lows, when a level stops working, and the exact rules XAUUSD Terminal uses to draw them.',
    published: '2026-12-08', updated: '2026-12-08', image: '/img/learn-support-resistance.jpg' },
  { slug: 'order-blocks-and-fair-value-gaps', title: 'Order blocks and fair value gaps in gold, explained',
    short: 'Order blocks and fair value gaps',
    description: 'What order blocks and fair value gaps are, how to spot them on a gold chart, when they are tested, filled or broken, and how XAUUSD Terminal marks them.',
    published: '2026-12-08', updated: '2026-12-08', image: '/img/learn-order-blocks.jpg' },
  { slug: 'liquidity-sweeps-bos-choch', title: 'Liquidity sweeps, equal highs and lows, BOS and CHoCH in gold',
    short: 'Sweeps, BOS and CHoCH',
    description: 'Where stop orders tend to rest on a gold chart, what a liquidity sweep is, how equal highs and lows form, and the difference between a break of structure and a change of character.',
    published: '2026-12-08', updated: '2026-12-08', image: '/img/learn-sweeps.jpg' },
  { slug: 'gold-liquidity-zones', title: 'Gold liquidity zones: estimated stop pools versus real order data',
    short: 'Gold liquidity zones',
    description: 'What liquidity means on a gold chart, where stop orders are likely to rest, why spot gold liquidity zones are estimates rather than order data, and how to read them without overtrusting them.',
    published: '2026-12-08', updated: '2026-12-08', image: '/img/chart-liquidity.jpg' },
  { slug: 'multi-timeframe-analysis', title: 'Multi-timeframe analysis for gold and how the technical score works',
    short: 'Multi-timeframe analysis and the score',
    description: 'How to read gold from the daily chart down to 15 minutes, what to do when timeframes disagree, and how the technical score adds up 13 indicator votes into Buy, Sell or Neutral.',
    published: '2026-12-08', updated: '2026-12-08', image: '/img/learn-score.jpg' },
  { slug: 'spot-gold-vs-gold-futures', title: 'Spot gold vs gold futures: prices, volume and what each chart shows',
    short: 'Spot gold vs gold futures',
    description: 'How spot XAU/USD differs from COMEX gold futures: dealer quotes versus one exchange, tick volume versus real volume, why futures trade above spot, and what that means for levels and liquidity.',
    published: '2026-12-08', updated: '2026-12-08', image: '/img/chart-levels.jpg' },
  { slug: 'cpi-jobs-report-fed-and-gold', title: 'CPI, the jobs report and Fed decisions: how US news moves gold',
    short: 'CPI, jobs reports and the Fed',
    description: 'When US inflation, jobs and Fed rate decisions come out in UTC, Pakistan, India and Dubai time, why gold reacts through real yields and the dollar, and how to handle the minutes around a release.',
    published: '2026-12-08', updated: '2026-12-08', image: '/img/learn-sessions.jpg' },
  { slug: 'cot-report-gold', title: 'The COT report for gold: what the big funds are doing',
    short: 'The COT report for gold',
    description: 'How to read the CFTC Commitments of Traders report for COMEX gold: who managed money is, what net long means, when the report comes out, and what it can and cannot tell you.',
    published: '2026-12-08', updated: '2026-12-08', image: '/img/chart-desktop.jpg' }
];

// Reference pages in the same layout at their own address (not under /learn): how the Terminal works. Their text is
// web/learn/<slug>.html like a guide's; they are listed under "More guides" on no page, but linked from every footer.
export const DOCS = [
  { slug: 'methodology', path: '/methodology', title: 'Methodology: how XAUUSD Terminal works out its levels, structure and setups',
    short: 'Methodology',
    description: 'The data XAUUSD Terminal uses, how often it updates, the exact rules behind every level, zone and score on the chart, how setups are validated, and what the numbers cannot tell you.',
    published: '2026-12-08', updated: '2026-12-09', image: '/img/chart-levels.jpg' }
];
export const docByPath = path => DOCS.find(d => d.path === path) || null;

export const SLUGS = ARTICLES.map(a => a.slug);
export const bySlug = slug => ARTICLES.find(a => a.slug === slug) || null;
// a guide's or reference page's address
export const pathOf = a => a.path || '/learn/' + a.slug;
// the newest change on any guide (the list page's date)
export const LIST_UPDATED = ARTICLES.reduce((d, a) => a.updated > d ? a.updated : d, '');
