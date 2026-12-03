// Replay validation for the setup analyzer (spec section 13). Runs the page's own detector and tracker
// (saRun / saTrack, loaded from web/xau-live.html) over a long candle history and prints, per setup type and
// mode, N, share reaching TP1, average R (expectancy), profit factor and maximum drawdown in R, separately for
// the development period and the holdout period, under a $0.20 and a $0.30 spread.
//
//   AURUM_COOKIE='aurum_session=…' node replay/setups.js    the live Cloudflare candle store (/api/history; it needs a
//                                                           signed-in session: copy the cookie from the browser)
//   node replay/setups.js --csv XAUUSD_M5.csv [--tz-offset 2 | --tz-name Europe/Athens] [--split 2024-01-01] [--out report.md]
//
// The CSV holds 5-minute XAUUSD candles: time,open,high,low,close[,volume], where time is ISO, unix seconds, or
// MetaTrader's "2020.01.02<sep>01:05" (date and time in two columns also works). Naive times are read in the
// archive's zone: --tz-offset hours (fixed) or --tz-name (IANA, follows daylight saving; MetaTrader servers are
// often UTC+2/+3 that way); times with Z or an offset, and unix seconds, are kept. 15m, 1H, 4H and 1D are built from it.
// A setup type may be switched on by default only when its holdout expectancy after spread is above zero with
// N >= 200 (spec 13.3); this script prints that verdict.
const fs = require('node:fs'), path = require('node:path');
const L = require('../audit/load.js')(path.resolve(__dirname, '../../xau-live.html'));
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const split = Date.parse(arg('--split', '2024-01-01') + 'T00:00:00Z') / 1000, tz = +arg('--tz-offset', 0) * 3600, tzName = arg('--tz-name');

// naive local times (MetaTrader exports, ISO without a zone) are the archive's local time: --tz-offset hours east
// of UTC, or --tz-name, an IANA zone whose offset follows daylight saving (e.g. Europe/Athens for many MT5
// servers). Times with Z or an explicit offset, and unix seconds, are instants already and are left alone.
function zoneOffset(zone, ms) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - ms;
}
function localToUtc(ms, zone, fixed) {
  if (!Number.isFinite(ms)) return NaN;   // a header line (MT5 writes <DATE> <TIME> …) or a broken date
  if (!zone) return ms - fixed * 1000;
  let utc = ms - zoneOffset(zone, ms);
  utc = ms - zoneOffset(zone, utc);   // second pass settles the hour around a daylight-saving change
  return utc;
}
function parseCsv(file, tzFixed, zone) {
  const rows = [];
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const f = line.trim().split(/[,;\t]/).map(x => x.trim().replace(/^"|"$/g, ''));
    if (f.length < 5) continue;
    let t, k = 1;
    if (/^\d{4}[.\-/]\d\d[.\-/]\d\d$/.test(f[0]) && /^\d\d:\d\d(:\d\d)?$/.test(f[1])) { t = localToUtc(Date.parse(f[0].replace(/[./]/g, '-') + 'T' + f[1] + 'Z'), zone, tzFixed) / 1000; k = 2; }
    else if (/^\d{9,10}$/.test(f[0])) t = +f[0];
    else {
      const iso = f[0].replace(/^(\d{4})\.(\d\d)\.(\d\d)/, '$1-$2-$3').replace(' ', 'T');
      if (/(Z|[+-]\d\d:?\d\d)$/.test(iso)) t = Date.parse(iso) / 1000;
      else t = localToUtc(Date.parse(iso + 'Z'), zone, tzFixed) / 1000;
    }
    const o = +f[k], h = +f[k + 1], l = +f[k + 2], c = +f[k + 3], v = +f[k + 4] || 0;
    if (!isFinite(t) || !(o > 0 && h >= Math.max(o, c, l) && l > 0 && l <= Math.min(o, c, h))) continue;
    rows.push({ t, o, h, l, c, v, open: false });
  }
  rows.sort((a, b) => a.t - b.t);
  return rows.filter((r, i) => !i || r.t !== rows[i - 1].t);
}
function agg(B, sec) {
  const out = [];
  for (const b of B) {
    const t = Math.floor(b.t / sec) * sec, x = out[out.length - 1];
    if (x && x.t === t) { x.h = Math.max(x.h, b.h); x.l = Math.min(x.l, b.l); x.c = b.c; x.v += b.v; }
    else out.push({ t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, open: false });
  }
  return out;
}
function daily(B) {
  const out = [];
  for (const b of B) {
    const t = L.tradingDay(b.t) * 86400, x = out[out.length - 1];
    if (x && x.t === t) { x.h = Math.max(x.h, b.h); x.l = Math.min(x.l, b.l); x.c = b.c; x.v += b.v; }
    else out.push({ t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, open: false });
  }
  return out;
}
async function fromStore() {
  const base = (process.env.AURUM_SITE || 'https://xauusdterminal.com') + '/api/history?limit=5000&tf=';
  const headers = process.env.AURUM_COOKIE ? { cookie: process.env.AURUM_COOKIE } : {};
  const get = async tf => {
    const r = await fetch(base + tf, { headers });
    if (r.status === 401) throw new Error('the candle store needs a signed-in session: set AURUM_COOKIE to the aurum_session cookie of a signed-in browser');
    return (await r.json()).bars.map(L.bqRow).filter(Boolean).filter(b => !b.open).sort((a, b) => a.t - b.t);
  };
  const s = { '5m': await get('5m'), '15m': await get('15m'), '1H': await get('1h'), '4H': await get('4h'), '1D': L.mergeSundays(await get('1d')) };
  return s;
}
function report(series, label) {
  const lines = ['## ' + label, '', 'Candles: ' + Object.entries(series).map(([k, v]) => k + ' ' + v.length + (v.length ? ' (' + new Date(v[0].t * 1000).toISOString().slice(0, 10) + ' → ' + new Date(v[v.length - 1].t * 1000).toISOString().slice(0, 10) + ')' : '')).join(', '), ''];
  const verdict = {};
  for (const spread of [0.20, 0.30]) {
    lines.push('### Spread $' + spread.toFixed(2), '', '| Type | Mode | Period | N | TP1 % | Avg R | Expectancy | PF | Max DD (R) |', '|---|---|---|---:|---:|---:|---:|---:|---:|');
    for (const id of ['scalp', 'intraday']) {
      const m = L.saMode(id), set = Object.assign(L.saDefaults(), { spread, types: { A: true, B: true, C: true, D: true } });
      const t0 = Date.now();
      const out = L.saRun({ m, B: series[m.ex], L: series[m.liq], X: series[m.bias], H1: series['1H'], H4: series['4H'], D: series['1D'], set, zc: {} });
      const ms = Date.now() - t0;
      for (const type of ['A', 'B', 'C', 'D']) {
        for (const [per, pick] of [['development', s => s.t < split], ['holdout', s => s.t >= split]]) {
          const tr = out.setups.filter(s => s.type === type && s.done && s.fill != null && pick(s)).sort((a, b) => a.t - b.t);
          const n = tr.length, sum = tr.reduce((a, s) => a + s.R, 0), win = tr.reduce((a, s) => a + Math.max(0, s.R), 0), loss = -tr.reduce((a, s) => a + Math.min(0, s.R), 0);
          let eq = 0, peak = 0, dd = 0; tr.forEach(s => { eq += s.R; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); });
          if (!n) continue;
          lines.push('| ' + L.SA_TYPES[type] + ' | ' + m.name + ' | ' + per + ' | ' + n + ' | ' + Math.round(100 * tr.filter(s => s.tp1).length / n) + ' | ' + (sum / n).toFixed(2) + ' | ' + (sum / n).toFixed(2) +
            ' | ' + (loss ? (win / loss).toFixed(2) : win ? '∞' : '—') + ' | ' + dd.toFixed(1) + ' |');
          if (per === 'holdout') { const key = type + ' ' + m.name; verdict[key] = verdict[key] || []; verdict[key].push({ spread, n, exp: sum / n }); }
        }
      }
      lines.push('| | ' + m.name + ' | (' + out.setups.length + ' published, ' + out.rejected.length + ' rejected, ' + ms + ' ms) | | | | | | |');
    }
    lines.push('');
  }
  lines.push('### Default-on verdict (holdout expectancy > 0 after spread with N ≥ 200, at both spreads)', '');
  ['A', 'B', 'C', 'D'].forEach(t => ['Scalp', 'Intraday'].forEach(md => {
    const v = verdict[t + ' ' + md] || [], pass = v.length === 2 && v.every(x => x.n >= 200 && x.exp > 0);
    lines.push('- ' + L.SA_TYPES[t] + ' · ' + md + ': ' + (pass ? 'passes' : 'does not pass (' + (v.length ? v.map(x => 'N ' + x.n + ', exp ' + x.exp.toFixed(2) + 'R at $' + x.spread.toFixed(2)).join('; ') : 'no holdout trades') + ')'));
  }));
  return lines.join('\n') + '\n';
}
(async () => {
  let series, label;
  const csv = arg('--csv');
  if (csv) {
    const m5 = parseCsv(csv, tz, tzName);
    if (m5.length < 1000) throw new Error('too few 5m candles in ' + csv + ' (' + m5.length + ')');
    // check the parsed range before trusting any holdout figure (a wrong zone shifts sessions and days)
    console.error('parsed ' + m5.length + ' 5m candles, ' + new Date(m5[0].t * 1000).toISOString() + ' → ' + new Date(m5[m5.length - 1].t * 1000).toISOString() + ' UTC (' + (tzName ? 'zone ' + tzName : 'offset ' + tz / 3600 + ' h') + ' for naive times)');
    series = { '5m': m5, '15m': agg(m5, 900), '1H': agg(m5, 3600), '4H': agg(m5, 14400), '1D': daily(m5) };
    label = 'Archive ' + path.basename(csv) + ' (split ' + new Date(split * 1000).toISOString().slice(0, 10) + ')';
  } else {
    series = await fromStore();
    label = 'Cloudflare candle store (' + new Date().toISOString().slice(0, 16) + 'Z)';
  }
  const md = report(series, label);
  const out = arg('--out');
  if (out) fs.writeFileSync(out, md); else process.stdout.write(md);
})().catch(e => { console.error(e.message); process.exitCode = 1; });
