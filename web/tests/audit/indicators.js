// The page's indicators against the technicalindicators library on the XAUUSD fixture. Fails above 0.01%.
// Stochastic: the page shows slow 14,3,3 (TradingView); the library's k is fast %K and its d (SMA 3 of
// fast %K) is slow %K, so slow %K is compared with the library's d and slow %D with an SMA 3 of that.
const fs = require('node:fs');
const env = require('../lib/env.js'), { ok, done } = require('../lib/check.js');
const L = require('./load.js')(env.html), T = require('technicalindicators');
const snap = JSON.parse(fs.readFileSync(env.snapshot, 'utf8'));
const last = a => { for (let i = a.length - 1; i >= 0; i--) if (a[i] != null) return a[i]; return null; };
for (const [tf, sec] of [['5m', 300], ['15m', 900], ['1H', 3600], ['1D', 86400]]) {
  let B = L.norm(snap.candles[tf].map(L.bqRow)); if (tf === '1D') B = L.mergeSundays(B);
  const c = B.map(b => b.c), h = B.map(b => b.h), l = B.map(b => b.l), I = L.indicators(B, sec);
  const macd = last(T.MACD.calculate({ values: c, fastPeriod: 12, slowPeriod: 26, signalPeriod: 9, SimpleMAOscillator: false, SimpleMASignal: false }));
  const st = T.Stochastic.calculate({ period: 14, signalPeriod: 3, high: h, low: l, close: c }).map(x => x.d).filter(v => v != null);
  const slowD = st.slice(-3).reduce((a, b) => a + b, 0) / 3;
  const pairs = [
    ['EMA 20', last(I.ema20), last(T.EMA.calculate({ period: 20, values: c }))],
    ['EMA 50', last(I.ema50), last(T.EMA.calculate({ period: 50, values: c }))],
    ['RSI 14', last(I.rsi), last(T.RSI.calculate({ period: 14, values: c }))],
    ['MACD', last(I.macd), macd.MACD], ['MACD signal', last(I.sig), macd.signal],
    ['Bollinger upper', last(I.bb.up), last(T.BollingerBands.calculate({ period: 20, values: c, stdDev: 2 })).upper],
    ['ATR 14', last(I.atr), last(T.ATR.calculate({ period: 14, high: h, low: l, close: c }))],
    ['Stoch slow %K', last(I.stoch.k), st[st.length - 1]], ['Stoch slow %D', last(I.stoch.d), slowD],
    ['ADX 14', last(I.adx.adx), last(T.ADX.calculate({ period: 14, high: h, low: l, close: c })).adx],
    ['CCI 20', last(I.cci), last(T.CCI.calculate({ period: 20, high: h, low: l, close: c }))]
  ];
  for (const [name, ours, ref] of pairs) {
    const diff = Math.abs(ours - ref) / (Math.abs(ref) || 1) * 100;
    ok(tf.padEnd(4) + name.padEnd(16) + ' ' + ours.toFixed(4) + ' vs ' + ref.toFixed(4), diff <= 0.01, +diff.toFixed(4) + '%');
  }
}
done();
