// Checks every chart marking against its own definition on the XAUUSD fixture, for each timeframe.
// Exits non-zero if any marking breaks its rule.
const fs = require('node:fs'), env = require('../lib/env.js');
const L = require('./load.js')(env.html);
const snap = JSON.parse(fs.readFileSync(env.snapshot, 'utf8'));
const SEC = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1H': 3600, '4H': 14400, '1D': 86400 };
const issues = [], info = [];
const bad = (tf, what, msg) => issues.push(tf.padEnd(4) + ' ' + what.padEnd(12) + ' ' + msg);
const ts = t => new Date(t * 1000).toISOString().slice(5, 16).replace('T', ' ');
for (const tf of Object.keys(SEC)) {
  let B = L.norm(snap.candles[tf].map(L.bqRow)); if (tf === '1D') B = L.mergeSundays(B);
  const n = B.length - 1, price = B[n].c, sec = SEC[tf], I = L.indicators(B, sec), atr = I.atr[n], sn = sec >= 86400 ? 3 : 4;
  // data sanity
  B.forEach((b, i) => { if (!(b.h >= Math.max(b.o, b.c) - 1e-9 && b.l <= Math.min(b.o, b.c) + 1e-9)) bad(tf, 'bar', 'OHLC inconsistent at ' + ts(b.t)); if (i && b.t <= B[i - 1].t) bad(tf, 'bar', 'time not increasing at ' + ts(b.t)); });
  const sw = L.swings(B, sn), st = L.structure(B, sw, sn);
  sw.forEach(s => { for (let k = 1; k <= sn; k++) { if (s.type === 'H' && (B[s.i - k].h > s.p || B[s.i + k].h > s.p)) bad(tf, 'swing', 'H not a local max ' + ts(B[s.i].t)); if (s.type === 'L' && (B[s.i - k].l < s.p || B[s.i + k].l < s.p)) bad(tf, 'swing', 'L not a local min ' + ts(B[s.i].t)); } });
  st.breaks.forEach(b => { const c = B[b.to].c; if (b.dir === 1 ? !(c > b.p) : !(c < b.p)) bad(tf, 'BOS/CHoCH', 'break bar does not close beyond level'); for (let k = b.from + 1; k < b.to; k++) if (b.dir === 1 ? B[k].c > b.p : B[k].c < b.p) { bad(tf, 'BOS/CHoCH', b.kind + ' at ' + ts(B[b.to].t) + ' is late: an earlier close at ' + ts(B[k].t) + ' already broke ' + b.p.toFixed(2)); break; } });
  const obs = L.orderBlocks(B, I.atr, sec);
  obs.forEach(o => { for (let k = o.made + 1; k < B.length; k++) if (o.dir === 1 ? B[k].c < o.bot : B[k].c > o.top) bad(tf, 'OB', 'invalidated OB still shown ' + ts(B[o.i].t)); if (o.dir === 1 && o.bot > price) bad(tf, 'OB', 'bull OB above price'); if (o.dir === -1 && o.top < price) bad(tf, 'OB', 'bear OB below price'); });
  const fv = L.fvgs(B, I.atr, sec);
  fv.forEach(g => { for (let k = g.i + 2; k < B.length; k++) { if (g.dir === 1 && B[k].l < g.top - 1e-9) bad(tf, 'FVG', 'bull FVG top not trimmed by later low ' + ts(B[g.i].t)); if (g.dir === -1 && B[k].h > g.bot + 1e-9) bad(tf, 'FVG', 'bear FVG not trimmed ' + ts(B[g.i].t)); } if (g.dir === 1 && g.bot > price) bad(tf, 'FVG', 'bull FVG fully above price ' + ts(B[g.i].t)); });
  L.equalLevels(B, sw, atr).forEach(e => { for (let k = e.to + 1; k < B.length; k++) if (e.t === 'H' ? B[k].h > e.p : B[k].l < e.p) bad(tf, 'EQH/EQL', 'swept level still shown'); });
  L.sweeps(B, sw, sn).forEach(s => { const b = B[s.i]; if (s.side === 'buy' ? !(b.h > s.p && b.c < s.p) : !(b.l < s.p && b.c > s.p)) bad(tf, 'sweep', 'not a wick-through-and-close-back ' + ts(b.t)); });
  const P = L.pools(B, sw, price); P.above.concat(P.below).forEach(s => { for (let k = s.i + 1; k < B.length; k++) if (s.type === 'H' ? B[k].h >= s.p : B[k].l <= s.p) bad(tf, 'pool', 'taken pool shown'); });
  const zones = L.srZones(B, sw, atr, price);
  zones.forEach(z => { if (z.kind === 'R' && z.bot <= price) bad(tf, 'S/R', 'resistance not above price'); if (z.kind === 'S' && z.top >= price) bad(tf, 'S/R', 'support not below price');
    // a level that price has closed through many times since it formed is not acting as S/R
    let wrong = 0; for (let k = z.last + 1; k < B.length; k++) if (z.kind === 'R' ? B[k].c > z.top : z.kind === 'S' ? B[k].c < z.bot : false) wrong++;
    if (wrong >= 3) bad(tf, 'S/R', z.kind + ' ' + z.mid.toFixed(2) + ' closed through ' + wrong + ' times against its role');
    info.push(tf.padEnd(4) + ' zone      ' + L.zoneName(z).padEnd(16) + z.mid.toFixed(2) + '  hits ' + z.hits + ' (swings ' + z.n + ', H' + z.nH + '/L' + z.nL + ')'); });
  const lq = L.liqModel(B, price, sw);
  lq.above.forEach(x => { if (x.p <= price) bad(tf, 'liq', 'short pocket below price'); }); lq.below.forEach(x => { if (x.p >= price) bad(tf, 'liq', 'long pocket above price'); });
  const ss = L.sessions(B, sec);
  if (ss && ss.last) { const s = ss.last; const hi = Math.max(...B.slice(s.from, s.to + 1).map(b => b.h)); if (Math.abs(hi - s.hi) > 1e-9) bad(tf, 'Asia', 'range high wrong'); if (new Date(B[s.to].t * 1000).getUTCHours() >= 6) bad(tf, 'Asia', 'runs past 06:00 UTC'); info.push(tf.padEnd(4) + ' Asia      ' + ts(B[s.from].t) + '..' + ts(B[s.to].t) + ' H ' + s.hi.toFixed(2) + ' L ' + s.lo.toFixed(2)); }
  info.push(tf.padEnd(4) + ' counts    swings ' + sw.length + ', breaks ' + st.breaks.length + ', OB ' + obs.length + ', FVG ' + fv.length + ', zones ' + zones.length + ', price ' + price.toFixed(2) + ', ATR ' + atr.toFixed(2));
}
const D = L.mergeSundays(L.norm(snap.candles['1D'].map(L.bqRow)));
for (const [tf, sec] of [['15m', 900], ['1H', 3600], ['4H', 14400], ['1D', 86400]]) { const pv = L.pivotsFromDaily(D, snap.fetchedAt / 1000, sec);
info.push('pivots ' + tf.padEnd(4) + ' mode ' + pv.mode + '  P ' + pv.P.toFixed(2) + ' R1 ' + pv.R1.toFixed(2) + ' S1 ' + pv.S1.toFixed(2) + ' | PDH ' + pv.PDH.toFixed(2) + ' PDL ' + pv.PDL.toFixed(2) + ' PWH ' + pv.PWH.toFixed(2) + ' PWL ' + pv.PWL.toFixed(2)); }
console.log(info.join('\n')); console.log('\nISSUES (' + issues.length + '):\n' + [...new Set(issues)].join('\n'));
process.exitCode = issues.length ? 1 : 0;
