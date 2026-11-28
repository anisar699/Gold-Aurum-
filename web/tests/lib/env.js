// Where the tests find the page, the data fixture and the chart library, in the repository (web/tests) or in
// the review package (tests/). Override with AURUM_HTML, AURUM_SNAPSHOT or LWFILE.
const path = require('node:path'), fs = require('node:fs');
const first = list => list.find(p => fs.existsSync(p)) || list[0];
const html = process.env.AURUM_HTML || first([path.resolve(__dirname, '../../xau-live.html'), path.resolve(__dirname, '../../src/xau-live.html')]);
const snapshot = process.env.AURUM_SNAPSHOT || first([path.resolve(__dirname, '../fixtures/snapshot.json'), path.resolve(__dirname, '../../artifact/snapshot.json')]);
// lightweight-charts only exports its ES module entry; its package.json is exported, so locate dist/ from it
function lw() {
  if (process.env.LWFILE) return process.env.LWFILE;
  return path.join(path.dirname(require.resolve('lightweight-charts/package.json')), 'dist', 'lightweight-charts.standalone.production.js');
}
module.exports = { html, snapshot, lw, out: path.resolve(__dirname, '../out') };
