  /* ======= DEMO bootstrap (only in the /demo build) ======= */
  // The demo runs the real chart on recorded candles from the site's own domain. There is no live feed, no account,
  // no admin or daily brief, and no connection to the price provider. Data comes from /api/public/demo.
  var DEMO = (function () { try { var m = document.querySelector('meta[name="aurum-demo"]'); return (m && JSON.parse(m.getAttribute('content'))) || {}; } catch (e) { return {}; } })();
  function demoDates(j) {
    var lo = Infinity, hi = 0;
    Object.keys(j.candles || {}).forEach(function (k) { (j.candles[k] || []).forEach(function (r) { var t = +(Array.isArray(r) ? r[0] : r.openTime ? Date.parse(r.openTime) / 1000 : r.t); if (t) { lo = Math.min(lo, t); hi = Math.max(hi, t); } }); });
    return { lo: lo === Infinity ? null : lo, hi: hi || null };
  }
  function demoStart() {
    setStatus('connecting', 'Loading'); $('loading').hidden = false; $('loadingText').textContent = 'Loading the demo…';
    getJSON(DEMO.url || '/api/public/demo', 8000).then(function (j) {
      if (!j || typeof j.candles !== 'object' || !j.candles) throw new Error('bad demo data');
      TFK.forEach(function (k) { if (Array.isArray(j.candles[k])) { var B = prepBars(k, j.candles[k]); if (B.length >= 30) S.bars[k] = B; } });
      if (!TFK.some(function (k) { return S.bars[k] && S.bars[k].length >= 30; })) throw new Error('empty demo data');
      S.src = 'snapshot'; S.snapAt = +j.fetchedAt || Date.now();
      var q = parseQuote(j.quote); if (q) { takeQuote(q); if (j.quote && j.quote.marketState) S.market = String(j.quote.marketState); quoteIntoBars(); }
      tickStatus();
      if (!S.bars[S.tf] || S.bars[S.tf].length < 30) { S.tf = TFK.find(function (k) { return S.bars[k] && S.bars[k].length >= 30; }) || S.tf; selectTfButtons(); }
      $('srcNote').textContent = 'Demo · recorded prices';
      var d = demoDates(j), range = d.lo ? new Date(d.lo * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ' – ' + new Date((d.hi || d.lo) * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : dayTime(S.snapAt);
      var bn = $('banner');
      bn.innerHTML = '<span class="ic"></span><span><b>Demo · recorded prices (' + esc(range) + ').</b> The full chart, with real levels, structure and setups — on saved data, so it does not move.</span>' +
        '<a class="go" href="/trial">Start free trial ↗</a><a href="/#pricing" style="color:var(--gold-soft);margin-left:4px;white-space:nowrap">See plans</a><button class="x" type="button" aria-label="Dismiss">×</button>';
      bn.hidden = false;
      bn.querySelector('.x').addEventListener('click', function () { bn.hidden = true; });
      recompute(true); fitRecent(); showChart();
    }).catch(function () {
      setStatus('offline', 'Demo unavailable');
      $('loadingText').innerHTML = 'The demo could not load right now. <a href="/trial">Start a free trial</a> to use the live chart.';
    });
  }
