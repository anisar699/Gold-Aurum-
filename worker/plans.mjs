// The landing page's plans and prices written into its HTML by the Worker, from the admin's settings (worker/site.mjs),
// so a reader that does not run JavaScript (a crawler, an AI assistant fetching the page, a screen reader before the
// script runs) gets the same prices a visitor sees. The page's script draws the same cards again in place of these
// (web/home.html), so nothing changes for a visitor. Also the short answer to "How much does it cost?" in the page's
// questions, and the product's structured data with the plans as offers (worker/seo.mjs).
const esc = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const NET = { trc20: 'TRC20', bep20: 'BEP20' };

// the markers in web/home.html the Worker fills (the build checks they are there)
export const PLANS_MARK = '<div class="plans" id="plans"></div>';
export const SUB_MARK = '<p class="sub" id="plansSub">One account, one device at a time. Email us to get access; your account is ready in minutes.</p>';
export const PRICE_MARK = '<p id="faqPrice">See Plans above for the current prices.</p>';
// the support address in the footer and in the "How do I contact you?" answer, empty in the file
export const FOOT_MAIL_MARK = '<span id="footMail"></span>';
export const FAQ_MAIL_MARK = '<span id="faqMail"></span>';

// an email to support with a ready subject and message (the page's own mail(): the same words)
function mail(site, subject, body) {
  return site.support ? 'mailto:' + site.support + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent('Hello,\n\n' + body + '\n\nThank you.') : null;
}

// the plan cards, as the page's script draws them; site = publicSite(settings)
export function plansHtml(site) {
  const plans = (site && site.plans) || [], pay = site && site.pay && site.pay.enabled;
  if (!plans.length) {
    const link = mail(site || {}, 'Plans and prices · XAUUSD Terminal', 'What are the plans and prices for XAUUSD Terminal?');
    return '<div class="plan"><h3>Monthly and yearly plans</h3><p class="note">Message us for current prices and offers.</p>' +
      '<a class="btn gold" href="' + esc(link || '/login') + '" style="margin-top:16px">' + (link ? 'Ask by email' : 'Sign in') + '</a></div>';
  }
  return plans.map((p, i) => {
    const best = p.best && plans.length > 1, hi = best || plans.length === 1, crypto = pay && p.usd && p.days;
    const link = mail(site, p.name + ' · XAUUSD Terminal', 'I would like the ' + p.name + (/\bplan$/i.test(p.name) ? '' : ' plan') + ' (' + p.price + (p.period ? ' ' + p.period.toLowerCase() : '') + ') of XAUUSD Terminal.');
    let h = '<div class="plan' + (hi ? ' best' : '') + '">' + (best ? '<span class="tag">Most popular</span>' : '') +
      '<h3>' + esc(p.name) + '</h3><div class="price">' + esc(p.price) + '</div>' + (p.period ? '<div class="per">' + esc(p.period) + '</div>' : '') +
      '<ul>' + (p.features || []).map(f => '<li>' + esc(f) + '</li>').join('') + '</ul>';
    if (crypto) h += '<a class="btn ' + (hi ? 'gold' : '') + '" href="/pay?plan=' + i + '">Pay ' + esc(p.usd) + ' USDT · instant access</a>' +
      '<p class="paynote">USDT on ' + site.pay.nets.map(n => NET[n] || n).join(' or ') + '. Your account is ready in minutes.</p>';
    if (link || !crypto) h += '<a class="btn ' + (hi && !crypto ? 'gold' : '') + (crypto ? ' alt' : '') + '" href="' + esc(link || '/login') + '">' +
      esc(link ? (crypto ? 'Or email us' : 'Get ' + p.name + ' by email') : 'Get ' + p.name) + '</a>';
    return h + '</div>';
  }).join('');
}

// "How much does it cost?" in one paragraph
export function priceAnswer(site) {
  const plans = (site && site.plans) || [], pay = site && site.pay && site.pay.enabled;
  if (!plans.length) return 'Message us for current prices and offers.' + (site && site.trial ? ' You can also start a free 1-day trial, no payment needed.' : '');
  return plans.map(p => p.name + ': ' + p.price + (p.period ? ' ' + p.period.toLowerCase() : '') + '.').join(' ') +
    (pay ? ' Paid in USDT on ' + site.pay.nets.map(n => NET[n] || n).join(' or ') + '.' : '') +
    (site.trial ? ' A free 1-day trial needs no payment.' : '');
}

// the landing page with its plans, the line under the heading and the price answer filled in (markers it lacks are left)
export function fillHome(html, site) {
  const plans = (site && site.plans) || [];
  const sub = site && site.pay && site.pay.enabled ? 'One account, one device at a time. Pay with USDT and your account is ready in minutes, or email us.' : null;
  return html
    .replace(PLANS_MARK, () => '<div class="plans' + (plans.length <= 1 ? ' one' : '') + '" id="plans">' + plansHtml(site) + '</div>')
    .replace(SUB_MARK, () => sub ? '<p class="sub" id="plansSub">' + sub + '</p>' : SUB_MARK)
    .replace(PRICE_MARK, () => '<p id="faqPrice">' + esc(priceAnswer(site)) + '</p>')
    .replace(FOOT_MAIL_MARK, () => mailSpan('footMail', ' · ', site))
    .replace(FAQ_MAIL_MARK, () => mailSpan('faqMail', ' at ', site));
}

// the support address as a link (the page's script writes the same), or the empty span when there is none
function mailSpan(id, lead, site) {
  const a = site && site.support;
  return a ? '<span id="' + id + '">' + lead + '<a href="mailto:' + esc(a) + '">' + esc(a) + '</a></span>' : '<span id="' + id + '"></span>';
}

// a plan's price in US dollars as a number string for structured data: its USDT price, or a "$10" price; null if
// neither (then the plan is left out of the offers rather than guessed)
export function planPrice(p) {
  if (p && typeof p.usd === 'number' && p.usd > 0) return String(p.usd);
  const m = /^\$\s?(\d{1,6}(?:\.\d{1,2})?)$/.exec(String((p && p.price) || '').trim());
  return m ? m[1] : null;
}
