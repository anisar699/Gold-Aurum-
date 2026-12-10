// Loads the page's pure analysis functions into Node by name, so they can be tested without a browser.
const fs = require('node:fs');
module.exports = function (file) {
  const src = fs.readFileSync(file, 'utf8');
  const grab = name => {
    const i = src.indexOf('  function ' + name + '(');
    if (i < 0) throw new Error('function not found in page: ' + name);
    let d = 0; const j = src.indexOf('{', i);
    for (let k = j; k < src.length; k++) { if (src[k] === '{') d++; else if (src[k] === '}') { d--; if (!d) return src.slice(i, k + 1); } }
  };
  const names = ['clamp', 'tradingDay', 'tradingWeek', 'mergeSundays', 'bqRow', 'norm', 'ema', 'sma', 'rsi', 'trueRange', 'wilder',
    'bollinger', 'vwapKey', 'vwap', 'supertrend', 'stoch', 'adx', 'williams', 'cci', 'swings', 'structure', 'swingMarks', 'srZones', 'zoneName',
    'contiguous', 'orderBlocks', 'fvgs', 'equalLevels', 'fib', 'volProfile', 'liqModel', 'sweeps', 'pools', 'zoneFmt', 'zoneMin',
    'sessions', 'lbmaFix', 'regime', 'regimeLabel', 'regimeClass', 'patAtr', 'patSide', 'patLead', 'patRise', 'patShare', 'patTri', 'patPick', 'chartPatterns', 'trendLines', 'monthKey', 'pivotsFromDaily', 'indicators', 'rate', 'verdict', 'bsearch', 'mergeHistory',
    'overlapZones', 'levelHits', 'retryDelay', 'saMode', 'saDefaults', 'saStr', 'saStrong', 'saPoolName', 'saSess', 'saSessName', 'saZonesAt',
    'saLotDec', 'saSize', 'saTrack', 'saGrade', 'saStats', 'saRun'];
  const constNames = ['LEVS', 'MMR', 'SA_TYPES', 'SA_TAGS', 'FIX_AT', 'PAT_H', 'PAT_EQ', 'PAT_AGE', 'PAT_BRK', 'PAT_FLAG', 'PAT_NAME'];
  const consts = constNames.map(n => src.match(new RegExp('var ' + n + ' = [^;]+;'))[0]).join('');
  const code = consts + 'var MAXBARS = 1200, FMT_LON, FMT_NY, zoneCache = {}, zoneCount = 0;' + names.map(grab).join('\n') +
    "FMT_LON = zoneFmt('Europe/London'); FMT_NY = zoneFmt('America/New_York'); return {" + names.concat(constNames).join(',') + '};';
  return new Function(code)();
};
