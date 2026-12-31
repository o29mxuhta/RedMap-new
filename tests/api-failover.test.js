// Client-side live-proxy failover in web/index.html: apiFetch tries the primary
// (BACKENDS.live), then each BACKENDS.liveFallbacks entry in order, sticks with
// the first host that answers, and returns to the primary after the retry window.
// When every host fails the original error must still reach the caller, so a
// blocked feed can never be rendered as a quiet sky.
// Run: node tests/api-failover.test.js
var fs = require('fs');
var path = require('path');

var html = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'), 'utf8');

function sliceBetween(startMarker, endMarker) {
  var start = html.indexOf(startMarker);
  if (start < 0) throw new Error('marker not found: ' + startMarker);
  var end = html.indexOf(endMarker, start);
  if (end < 0) throw new Error('end marker not found: ' + endMarker);
  return html.slice(start, end + endMarker.length);
}

// Everything apiFetch depends on that lives at top level in index.html. The
// slice deliberately starts at PROXY_BASE: including the real
// fetchConcurrentRead would shadow the stubbed transport below.
var SRC = sliceBetween('var PROXY_BASE = BACKENDS.live; ', 'return answered.response;')
  + '\n    });\n}'
  + '\n' + sliceBetween('function resetProxy() {', 'proxyPrimaryRetryAt = 0;\n}');

var passed = 0, failed = 0;
function eq(name, a, b) {
  if (JSON.stringify(a) === JSON.stringify(b)) passed++;
  else { failed++; console.log('FAIL ' + name + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
}
function ok(name, cond, detail) {
  if (cond) passed++;
  else { failed++; console.log('FAIL ' + name + (detail ? ': ' + detail : '')); }
}

// Build apiFetch in a sandbox with a stubbed transport.
function harness(backends, transport) {
  var calls = [];
  var warnings = [];
  function fetchConcurrentRead(key, url, options) {
    calls.push(url);
    return Promise.resolve().then(function () { return transport(url); });
  }
  // The slice also contains the page's own fetchConcurrentRead declaration, and
  // eval hoists it over the parameter — so the stub is installed after eval, on
  // the same binding apiFetch closes over. Nothing here may reach the network.
  var factory = new Function(
    'BACKENDS', 'apiPrefix', '__transport', 'console', 'FF',
    'var __src = ' + JSON.stringify(SRC) + ';\n' +
    'eval(__src);\n' +
    'fetchConcurrentRead = __transport;\n' +
    'return { apiFetch: apiFetch, state: function () { return { PROXY_BASE: PROXY_BASE, proxyPrimaryRetryAt: proxyPrimaryRetryAt, apiPrefix: apiPrefix }; }, reset: resetProxy };'
  );
  var api = factory(
    backends,
    '/api',
    fetchConcurrentRead,
    { warn: function (m) { warnings.push(String(m)); }, log: function () {}, error: function () {} },
    {}
  );
  return { apiFetch: api.apiFetch, state: api.state, reset: api.reset, calls: calls, warnings: warnings };
}

function response(status) {
  return {
    ok: status >= 200 && status < 300,
    status: status,
    headers: { get: function () { return null; } },
    // apiFetch reads the body itself so the timeout covers a stalled body too.
    text: function () { return Promise.resolve(''); }
  };
}

var PROD = {
  history: 'https://history.redmap.me',
  live: 'https://api2.redmap.me',
  liveFallbacks: ['https://api.redmap.me', 'https://redmap-live-backup2.xanaxmap.workers.dev'],
  analytics: 'https://oref-proxy.xanaxmap.workers.dev'
};
var DEV = {
  history: 'https://redmap-history-api-dev.xanaxmap.workers.dev',
  live: 'https://redmap-live-api-dev.xanaxmap.workers.dev',
  liveFallbacks: ['https://redmap-live-backup-dev.xanaxmap.workers.dev'],
  analytics: 'https://oref-proxy-dev.xanaxmap.workers.dev'
};

// --- static expectations on the shipped page -------------------------------
function fallbackList(marker) {
  var start = html.indexOf(marker);
  if (start < 0) throw new Error('fallback list marker not found: ' + marker);
  var open = html.indexOf('[', start);
  var close = html.indexOf(']', open);
  return html.slice(open, close + 1);
}
var prodFallbacks = fallbackList("      live: 'https://api2.redmap.me',");
var devFallbacks = fallbackList("      live: 'https://redmap-live-api-dev.xanaxmap.workers.dev',");
ok('production has two fallbacks', (prodFallbacks.match(/'https:\/\//g) || []).length === 2, prodFallbacks);
ok('production fallback order', prodFallbacks.indexOf("'https://api.redmap.me'") < prodFallbacks.indexOf("'https://redmap-live-backup2.xanaxmap.workers.dev'"), prodFallbacks);
ok('primary is not repeated in its own fallback list', prodFallbacks.indexOf('api2.redmap.me') < 0, prodFallbacks);
ok('dev fallback pool is separate', devFallbacks.indexOf('api2.redmap.me') < 0 && devFallbacks.indexOf('redmap-live-backup-dev') > 0, devFallbacks);
var timeout = /var PROXY_FETCH_TIMEOUT_MS = (\d+);/.exec(html);
ok('fetch timeout declared', !!timeout);
ok('fetch timeout is short', !!timeout && Number(timeout[1]) <= 8000, timeout && timeout[1]);
ok('retry window declared', /var PROXY_RETRY_PRIMARY_MS = \d+;/.test(html));

// --- behaviour -------------------------------------------------------------
var t;

// 1: healthy primary -> single call, no switch
t = harness(PROD, function () { return response(200); });
t.apiFetch('alerts').then(function (resp) {
  eq('healthy primary returns 200 response', resp.status, 200);
  eq('healthy primary single call', t.calls.length, 1);
  eq('healthy primary stays primary', t.state().PROXY_BASE, PROD.live);
  return t;
}).then(function () {
  // 2: transport failure on primary -> first fallback, sticky
  var seen = [];
  var h = harness(PROD, function (url) {
    seen.push(url);
    if (url.indexOf(PROD.live) === 0) return Promise.reject(new Error('network down'));
    return response(200);
  });
  return h.apiFetch('alerts').then(function (resp) {
    eq('failover returns 200', resp.status, 200);
    eq('failover used two hosts', h.calls.length, 2);
    eq('failover moved to first fallback', h.state().PROXY_BASE, PROD.liveFallbacks[0]);
    ok('failover recorded retry deadline', h.state().proxyPrimaryRetryAt > Date.now());
    ok('failover logged a warning', h.warnings.length >= 1, JSON.stringify(h.warnings));
    // 3: sticky -> next poll goes straight to the fallback
    return h.apiFetch('alerts').then(function () {
      eq('sticky fallback skips the dead primary', h.calls.length, 3);
      eq('sticky call target', h.calls[2].indexOf(PROD.liveFallbacks[0]), 0);
      return h;
    });
  });
}).then(function () {
  // 4: primary answers 503 -> fails over, and the error is not swallowed
  var h = harness(PROD, function (url) {
    if (url.indexOf(PROD.live) === 0) return response(503);
    return response(200);
  });
  return h.apiFetch('history').then(function (resp) {
    eq('503 on primary fails over', resp.status, 200);
    eq('503 failover used first fallback', h.state().PROXY_BASE, PROD.liveFallbacks[0]);
  });
}).then(function () {
  // 5: everything fails -> the last error rejects, no fake empty payload
  var h = harness(PROD, function (url) {
    if (url.indexOf(PROD.liveFallbacks[1]) === 0) return response(500);
    return Promise.reject(new Error('blocked'));
  });
  return h.apiFetch('alerts').then(function () {
    failed++; console.log('FAIL all-hosts-down resolved instead of rejecting');
  }, function (err) {
    eq('all hosts tried', h.calls.length, 3);
    eq('last error surfaces', err.message, 'HTTP 500');
    eq('failed session keeps original primary for the retry', h.state().PROXY_BASE, PROD.live);
  });
}).then(function () {
  // 6: dev hosts fail over within their own dev pool, never to production
  var h = harness(DEV, function (url) {
    if (url.indexOf(DEV.live) === 0) return Promise.reject(new Error('dev down'));
    return response(200);
  });
  return h.apiFetch('alerts').then(function () {
    eq('dev failover target', h.state().PROXY_BASE, DEV.liveFallbacks[0]);
    ok('dev never falls back to production', h.calls.every(function (u) { return u.indexOf('api2.redmap.me') < 0; }), JSON.stringify(h.calls));
  });
}).then(function () {
  // 8: sticky fallback, the whole fallback pool down, primary recovered -> the
  // primary is still tried and the selection returns to it
  var down = { primary: true, fallbacks: false };
  var h = harness(PROD, function (url) {
    if (url.indexOf(PROD.live) === 0) {
      return down.primary ? Promise.reject(new Error('primary down')) : response(200);
    }
    return down.fallbacks ? Promise.reject(new Error('fallback down')) : response(200);
  });
  return h.apiFetch('alerts').then(function () {
    eq('sticky moved to first fallback', h.state().PROXY_BASE, PROD.liveFallbacks[0]);
    down.primary = false;
    down.fallbacks = true;
    h.calls.length = 0;
    return h.apiFetch('alerts').then(function (resp) {
      eq('recovered primary answers', resp.status, 200);
      eq('primary tried after the fallback pool', h.calls.length, 3);
      eq('recovered primary is used', h.calls[2].indexOf(PROD.live), 0);
      eq('selection returns to the primary', h.state().PROXY_BASE, PROD.live);
    });
  });
}).then(function () {
  // 7: resetProxy returns to the primary and re-reads the fallback list
  var h = harness(PROD, function (url) {
    if (url.indexOf(PROD.live) === 0) return Promise.reject(new Error('down'));
    return response(200);
  });
  return h.apiFetch('alerts').then(function () {
    eq('switched before reset', h.state().PROXY_BASE, PROD.liveFallbacks[0]);
    h.reset();
    eq('reset returns to primary', h.state().PROXY_BASE, PROD.live);
    eq('reset clears retry deadline', h.state().proxyPrimaryRetryAt, 0);
  });
}).then(function () {
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}).catch(function (err) {
  console.log('FAIL unexpected: ' + (err && err.stack || err));
  process.exit(1);
});
