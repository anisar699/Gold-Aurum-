// Serves the page (optionally exposing internals for tests) and the snapshot fixture on a local port.
const fs = require('node:fs'), http = require('node:http');
const env = require('./env.js');
module.exports = async function serve(expose) {
  let html = fs.readFileSync(env.html, 'utf8');
  if (expose) html = html.replace('  boot();', '  window.review={' + expose + '}; boot();');
  const snap = fs.readFileSync(env.snapshot);
  const app = http.createServer((q, r) => {
    if (q.url.split('?')[0] === '/snapshot.json') { r.setHeader('content-type', 'application/json'); return r.end(snap); }
    r.setHeader('content-type', 'text/html'); r.end(html);
  });
  await new Promise(r => app.listen(0, '127.0.0.1', r));
  return { url: 'http://127.0.0.1:' + app.address().port + '/', close: () => app.close() };
};
