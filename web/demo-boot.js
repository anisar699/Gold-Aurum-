  /* ======= DEMO bootstrap (only in the /demo build) ======= */
  // The demo runs the real chart on recorded candles from the site's own domain. There is no live feed, no account,
  // no admin or daily brief, and no connection to the price provider. Data comes from /api/public/demo.
  // It has three states from the start (audit C6): loading, ready, and error with a Retry that asks again without
  // reloading the page. In every state, timeframe changes and the browser going off- or online stay in the demo:
  // nothing is asked of the live feed or of the account API. Its saved preferences are its own (STORE_KEY).
  // Links leave the frame it may be shown in (target _top: the trial and plans pages refuse to be framed, audit C8).
  var DEMO = (function () { try { var m = document.querySelector('meta[name="aurum-demo"]'); return (m && JSON.parse(m.getAttribute('content'))) || {}; } catch (e) { return {}; } })();
  S.demo = { state: 'loading', msg: 'Loading the demo…' };
  var demoBusy = false, demoInfo = null;
  // the time range of the recorded candles, and how far the recording goes (from the smallest timeframe): the close
  // of its newest candle, or the moment it was recorded when that candle was still open (partial, chart audit TA2)
  function demoDates() {
    var lo = Infinity, hi = 0, lastClose = null;
    TFK.forEach(function (k) { var B = S.bars[k]; if (B && B.length) { lo = Math.min(lo, B[0].t); hi = Math.max(hi, B[B.length - 1].t); } });
    var small = TFK.find(function (k) { return S.bars[k] && S.bars[k].length; });
    if (small) {
      var B = S.bars[small], b = B[B.length - 1], end = (b.t + TF[small].sec) * 1000, cap = S.capBy && S.capBy[small];
      lastClose = b.open && cap && cap < end ? cap : end;
    }
    return { lo: lo === Infinity ? null : lo * 1000, hi: hi ? hi * 1000 : null, lastClose: lastClose };
  }
  // "21 Apr 2025 – 3 Dec 2026": both years when they differ, in the chart's chosen time zone (audit U2)
  function demoRange(lo, hi) {
    var a = new Date(lo), b = new Date(hi), y0 = FMT.y.format(a), y1 = FMT.y.format(b);
    return FMT.d.format(a) + ' ' + FMT.mo.format(a) + (y0 !== y1 ? ' ' + y0 : '') + ' – ' + FMT.d.format(b) + ' ' + FMT.mo.format(b) + ' ' + y1;
  }
  function demoBanner() {
    if (!demoInfo) return;
    var bn = $('banner'), d = demoInfo, z = tzShort(d.lastClose);
    // a phone shows the short form (site audit F6): the same facts in two lines, so the chart starts higher
    bn.innerHTML = '<span class="ic"></span><span><b>Demo<span class="long"> · recorded candles, no sign-up.</span></b><span class="short"> ·</span> <span class="long">' + esc(demoRange(d.lo, d.hi)) + ' · </span>recorded up to ' + esc(dayTime(d.lastClose)) + (z ? ' ' + esc(z) : '') +
      '<span class="long">. Price-derived levels, structure and estimated liquidity zones; setups are <a href="/methodology#setups" target="_blank" rel="noopener">unvalidated</a>. Saved data, so it does not move. The live chart is separate.</span>' +
      '<span class="short">. Liquidity zones are estimated; setups are <a href="/methodology#setups" target="_blank" rel="noopener">unvalidated</a>.</span></span>' +
      '<a class="go" href="/trial" target="_top">Start free trial ↗</a><a href="/#pricing" target="_top" style="color:var(--gold-soft);margin-left:4px;white-space:nowrap">See plans</a><button class="x" type="button" aria-label="Dismiss">×</button>';
    if (!d.closed) bn.hidden = false;
    bn.querySelector('.x').addEventListener('click', function () { bn.hidden = true; d.closed = true; });
  }
  function demoFail() {
    S.demo.state = 'error';
    S.demo.msg = 'The demo could not load right now.<br><button class="iconbtn" id="demoRetry" type="button">Retry</button> or <a href="/trial" target="_top">start a free trial</a> to use the live chart.';
    tickStatus(); $('loading').hidden = false; $('loadingText').innerHTML = S.demo.msg;
  }
  function demoStart() {
    if (demoBusy || S.demo.state === 'ready') return;   // one request at a time, however often Retry is pressed
    demoBusy = true;
    S.demo.state = 'loading'; S.demo.msg = 'Loading the demo…';
    tickStatus(); $('loading').hidden = false; $('loadingText').textContent = S.demo.msg;
    getJSON(DEMO.url || '/api/public/demo', 8000).then(function (j) {
      if (!j || typeof j.candles !== 'object' || !j.candles) throw new Error('bad demo data');
      var got = {};
      TFK.forEach(function (k) { if (Array.isArray(j.candles[k])) { var B = prepBars(k, j.candles[k]); if (B.length >= 30) got[k] = B; } });
      if (!TFK.some(function (k) { return got[k]; })) throw new Error('empty demo data');
      Object.keys(got).forEach(function (k) { S.bars[k] = got[k]; });
      // when each timeframe was recorded: a candle still open then is partial and marks no structure (closedBars).
      // An older answer without it counts as recorded when it was put together.
      S.capBy = {}; TFK.forEach(function (k) { var c = j.captured && +j.captured[k]; S.capBy[k] = c > 0 ? c : +j.builtAt || null; });
      S.src = 'snapshot'; S.demo.state = 'ready';
      demoInfo = demoDates(); S.snapAt = demoInfo.lastClose;
      // the newest recorded close, at that candle's own close time: no bid, ask or spread (audit C5)
      var q = parseQuote(j.quote); if (q) { takeQuote(q); S.market = 'closed'; quoteIntoBars(); }
      ['bid', 'ask', 'spr'].forEach(function (id) { $(id).title = 'Not recorded in the demo'; });
      $('srcNote').textContent = 'Demo · recorded candles';
      tickStatus(); demoBanner();
      if (!S.bars[S.tf] || S.bars[S.tf].length < 30) { S.tf = TFK.find(function (k) { return S.bars[k] && S.bars[k].length >= 30; }) || S.tf; selectTfButtons(); }
      recompute(true); fitRecent(); showChart();
    }).catch(demoFail).then(function () { demoBusy = false; });
  }
  $('loading').addEventListener('click', function (e) { if (e.target.closest('#demoRetry')) demoStart(); });
  // the range and the last candle follow the chosen time zone
  $('tz').addEventListener('change', demoBanner);
