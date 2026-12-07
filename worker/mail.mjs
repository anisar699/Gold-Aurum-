// The admin's notification emails (new support message, a sale, a payment to check), sent by the Worker through
// Cloudflare Email Routing's send_email binding to the owner's verified address: free on every plan. This module
// only builds the message (plain text, UTF-8); index.mjs sends it.

const b64 = s => { const bytes = new TextEncoder().encode(s); let bin = ''; for (const x of bytes) bin += String.fromCharCode(x); return btoa(bin); };
// a header value never carries a line break (no header can be injected through customer text)
const clean = s => String(s == null ? '' : s).replace(/[\r\n]+/g, ' ').trim();
const addr = s => { const a = clean(s); return /^[^\s<>"@,;]+@[^\s<>"@,;]+$/.test(a) ? a : ''; };
// RFC 2047: a subject or name with non-ASCII characters
const word = s => /^[\x20-\x7e]*$/.test(s) ? s : '=?UTF-8?B?' + b64(s) + '?=';

export function buildMime({ from, fromName, to, replyTo, subject, text, id, date = new Date() }) {
  const f = addr(from), t = addr(to), r = addr(replyTo);
  if (!f || !t) throw new Error('mail: bad from or to address');
  const body = b64(String(text || '').replace(/\r?\n/g, '\r\n')).replace(/.{1,76}/g, '$&\r\n');
  return [
    'From: ' + (fromName ? word(clean(fromName)) + ' ' : '') + '<' + f + '>',
    'To: <' + t + '>',
    ...(r ? ['Reply-To: <' + r + '>'] : []),
    'Subject: ' + word(clean(subject)),
    'Date: ' + date.toUTCString().replace('GMT', '+0000'),
    'Message-ID: <' + clean(id || Date.now().toString(36) + Math.random().toString(36).slice(2)) + '@' + f.split('@')[1] + '>',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    body
  ].join('\r\n');
}

// the three notices: what the subject and text say
export function supportNotice(t, site) {
  return { replyTo: t.email, subject: `[#${t.no}] ${t.topicLabel} · ${t.email}`,
    text: [`New message on Help & Support (ticket #${t.no})`, '', `Topic: ${t.topicLabel}`, `From: ${t.email}`, t.username ? `Username: ${t.username}` : null,
      t.order ? `Order: ${site}/pay/${t.order}` : null, '', t.message, '', '—', `Reply to this email to answer ${t.email} directly.`,
      `Then mark it Done in the Support inbox: ${site}/admin`].filter(x => x !== null).join('\n') };
}
// a Refer & Earn member asked for their balance (refer.mjs): the owner sends it by hand, then marks it paid
export function withdrawalNotice(w, site) {
  return { subject: `Withdrawal request: ${w.usd} USDT (${w.net === 'trc20' ? 'TRC20' : 'BEP20'}) · ${w.username}`,
    text: [`A Refer & Earn member asked to withdraw their balance.`, '', `Member: ${w.username} (code ${w.code})`, `Amount: ${w.usd} USDT`,
      `Network: ${w.net === 'trc20' ? 'USDT TRC20 (Tron)' : 'USDT BEP20 (BNB Smart Chain)'}`, `Address: ${w.address}`, '',
      `Send it from your wallet, then mark it Paid (or Reject it) under "Refer & Earn": ${site}/admin`].join('\n') };
}
export function paymentNotice(o, r, site, explorer) {
  const who = (o.kind === 'new' ? 'new account ' : 'renewal of ') + o.username, net = o.net === 'trc20' ? 'TRC20' : 'BEP20';
  if (r.status === 'paid') {
    return { subject: `New sale: ${o.plan} · ${r.received || o.amount} USDT (${net}) · ${o.username}`,
      text: [`A payment was received and applied.`, '', `What: ${who}, ${o.plan} (${o.days} days)`, `Paid: ${r.received || o.amount} USDT on ${net} (order amount ${o.amount})`,
        r.accessTo ? `Access until: ${new Date(r.accessTo * 1000).toUTCString().slice(0, 16)}` : null, o.contact ? `Contact: ${o.contact}` : null,
        r.txid && explorer ? `Transaction: ${explorer + r.txid}` : null, '', `Orders: ${site}/admin`].filter(x => x !== null).join('\n') };
  }
  return { subject: `Payment to check: ${o.username} · ${o.plan} (${net})`,
    text: [`A payment needs your check before the account is ${o.kind === 'new' ? 'created' : 'extended'}.`, '', `What: ${who}, ${o.plan}`,
      `Why: ${r.note || 'see the order'}`, r.received ? `Received: ${r.received} USDT on ${net} (order amount ${o.amount})` : `Order amount: ${o.amount} USDT on ${net}`,
      o.contact ? `Contact: ${o.contact}` : null, r.txid && explorer ? `Transaction: ${explorer + r.txid}` : null, '',
      `Check the payment in your wallet, then Approve or Cancel it under "USDT orders": ${site}/admin`].filter(x => x !== null).join('\n') };
}
