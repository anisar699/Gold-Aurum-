// Tiny assertion log: every check prints PASS/FAIL; done() sets a non-zero exit code if anything failed.
let fails = 0;
function ok(name, cond, info) {
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (info !== undefined ? '  ' + JSON.stringify(info) : ''));
  if (!cond) fails++;
}
function done(extraErrors) {
  if (extraErrors && extraErrors.length) { console.log('page errors:', extraErrors); fails++; }
  console.log(fails ? fails + ' FAILED' : 'ALL PASSED');
  process.exitCode = fails ? 1 : 0;
}
module.exports = { ok, done };
