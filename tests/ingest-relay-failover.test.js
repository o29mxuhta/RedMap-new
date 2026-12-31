// Relay failover in the ingestion worker: the history fetch tries the service
// bindings (RELAY_PRIMARY, then RELAY_SECONDARY) and only then the HTTP
// HISTORY_PROXY_URL. Same-account Worker-to-Worker HTTP is blocked by Cloudflare
// (error 1042), which is why the binding path exists; a failure on any relay
// must fall through to the next one, and when every relay fails the window must
// stay unprocessed ('error') instead of being archived as empty.
// Run: node tests/ingest-relay-failover.test.js

var passed = 0, failed = 0;
function assert(condition, msg) {
  if (condition) { passed++; }
  else { failed++; console.error('  FAIL: ' + msg); }
}
function section(name) { console.log('\n' + name); }

// 2026-11-01T12:03:30Z = 14:03:30 Israel (UTC+2) -> window [13:45, 14:00).
var SCHEDULED_MS = Date.parse('2026-11-01T12:03:30Z');
var DAY_KEY = '2026-11-01.jsonl';
var MARKER_KEY = 'meta/2026-11-01T13:45';

function ext(rid, city, time) {
  return { data: city, alertDate: '2026-11-01T' + time, category_desc: 'ירי רקטות וטילים', rid: rid };
}

function makeBucket() {
  var store = new Map();
  var etags = {};
  var n = 0;
  return {
    store: store,
    get: async function (key) {
      if (!store.has(key)) return null;
      if (!etags[key]) etags[key] = 'etag-seed';
      return { text: async function () { return store.get(key); }, etag: etags[key] };
    },
    put: async function (key, value, opts) {
      if (opts && opts.onlyIf && opts.onlyIf.etagMatches && etags[key] !== opts.onlyIf.etagMatches) return null;
      if (opts && opts.onlyIf && opts.onlyIf.etagDoesNotMatch === '*' && store.has(key)) return null;
      store.set(key, value);
      etags[key] = 'etag-' + (++n);
      return { key: key, etag: etags[key] };
    },
    delete: async function (key) { store.delete(key); delete etags[key]; },
    list: async function () { return { objects: [] }; },
  };
}

function okResponse(payload) {
  return {
    ok: true, status: 200,
    headers: { get: function (k) { return k === 'X-Upstream-Status' ? '200' : null; } },
    text: async function () { return JSON.stringify(payload); },
  };
}

function badResponse(status) {
  return {
    ok: false, status: status,
    headers: { get: function () { return null; }, entries: function () { return []; } },
    text: async function () { return 'upstream said ' + status; },
  };
}

// binding(name, behaviour) -> a service-binding stub whose fetch() either
// resolves with a response or rejects, and records that it was called.
function binding(calls, name, behaviour) {
  return {
    fetch: async function (url) {
      calls.push(name + ' ' + url);
      // The relay only serves the history route, so a wrong path must fail the
      // run loudly instead of quietly passing the test.
      if (url !== 'https://relay/api2/alarms-history') throw new Error('unexpected relay url: ' + url);
      return behaviour();
    },
  };
}

function run(worker, env) {
  return worker.scheduled({ scheduledTime: SCHEDULED_MS }, env, { waitUntil: function () {} });
}

function lines(bucket, key) {
  return (bucket.store.get(key) || '').split('\n').filter(function (l) { return l.trim(); });
}

(async function () {
  var mod = await import('../ingestion/src/index.js');
  var worker = mod.default;

  section('1. Healthy primary archives the window; secondary and HTTP are not called');
  var calls1 = [];
  var b1 = makeBucket();
  var http1 = 0;
  global.fetch = async function () { http1++; return okResponse([]); };
  await run(worker, {
    HISTORY_BUCKET: b1,
    HISTORY_PROXY_URL: 'https://relay.test',
    RELAY_PRIMARY: binding(calls1, 'primary', function () { return okResponse([ext(201, 'עפולה', '13:47:15')]); }),
    RELAY_SECONDARY: binding(calls1, 'secondary', function () { return okResponse([ext(999, 'חיפה', '13:47:15')]); }),
  });
  assert(calls1.length === 1 && calls1[0].indexOf('primary') === 0, 'only the primary was called, got ' + JSON.stringify(calls1));
  assert(http1 === 0, 'HTTP fallback untouched when the primary answers');
  assert(lines(b1, DAY_KEY).length === 1, 'primary payload archived, got ' + lines(b1, DAY_KEY).length);
  assert(b1.store.get(MARKER_KEY) === '1', 'marker counts the archived record, got ' + b1.store.get(MARKER_KEY));

  section('2. Primary rejecting like the 1042 block falls through to the secondary');
  var calls2 = [];
  var b2 = makeBucket();
  global.fetch = async function () { throw new Error('HTTP fallback must not run'); };
  await run(worker, {
    HISTORY_BUCKET: b2,
    HISTORY_PROXY_URL: 'https://relay.test',
    RELAY_PRIMARY: binding(calls2, 'primary', function () { throw new Error('error code: 1042'); }),
    RELAY_SECONDARY: binding(calls2, 'secondary', function () { return okResponse([ext(202, 'נצרת', '13:47:15')]); }),
  });
  assert(calls2.length === 2, 'primary then secondary, got ' + JSON.stringify(calls2));
  assert(lines(b2, DAY_KEY).length === 1, 'secondary payload archived, got ' + lines(b2, DAY_KEY).length);
  assert((b2.store.get(DAY_KEY) || '').indexOf('202') !== -1, 'the archived record came from the secondary');

  section('3. Non-200 primary falls through to the secondary');
  var calls3 = [];
  var b3 = makeBucket();
  global.fetch = async function () { throw new Error('HTTP fallback must not run'); };
  await run(worker, {
    HISTORY_BUCKET: b3,
    HISTORY_PROXY_URL: 'https://relay.test',
    RELAY_PRIMARY: binding(calls3, 'primary', function () { return badResponse(502); }),
    RELAY_SECONDARY: binding(calls3, 'secondary', function () { return okResponse([ext(203, 'חיפה', '13:47:15')]); }),
  });
  assert(calls3.length === 2, 'both bindings tried, got ' + JSON.stringify(calls3));
  assert(lines(b3, DAY_KEY).length === 1, 'archived from the secondary, got ' + lines(b3, DAY_KEY).length);

  section('4. Malformed payload on the primary falls through instead of archiving garbage');
  var calls4 = [];
  var b4 = makeBucket();
  global.fetch = async function () { throw new Error('HTTP fallback must not run'); };
  await run(worker, {
    HISTORY_BUCKET: b4,
    HISTORY_PROXY_URL: 'https://relay.test',
    RELAY_PRIMARY: binding(calls4, 'primary', function () { return okResponse([{ data: 'עפולה', alertDate: '2026-11-01T13:47:15', rid: 'not-a-number' }]); }),
    RELAY_SECONDARY: binding(calls4, 'secondary', function () { return okResponse([ext(204, 'עפולה', '13:47:15')]); }),
  });
  assert(calls4.length === 2, 'both bindings tried, got ' + JSON.stringify(calls4));
  assert((b4.store.get(DAY_KEY) || '').indexOf('204') !== -1, 'clean secondary record archived');
  assert((b4.store.get(DAY_KEY) || '').indexOf('not-a-number') === -1, 'malformed record never archived');

  section('5. Both bindings down falls back to the HTTP relay');
  var calls5 = [];
  var b5 = makeBucket();
  var http5 = 0;
  global.fetch = async function () { http5++; return okResponse([ext(205, 'עפולה', '13:47:15')]); };
  await run(worker, {
    HISTORY_BUCKET: b5,
    HISTORY_PROXY_URL: 'https://relay.test',
    RELAY_PRIMARY: binding(calls5, 'primary', function () { throw new Error('error code: 1042'); }),
    RELAY_SECONDARY: binding(calls5, 'secondary', function () { return badResponse(500); }),
  });
  assert(calls5.length === 2, 'both bindings tried before HTTP, got ' + JSON.stringify(calls5));
  assert(http5 === 1, 'HTTP relay used once as the last resort, got ' + http5);
  assert(lines(b5, DAY_KEY).length === 1, 'HTTP payload archived, got ' + lines(b5, DAY_KEY).length);

  section('6. Every relay failing leaves the window unprocessed, never archived as empty');
  var calls6 = [];
  var b6 = makeBucket();
  b6.store.set(MARKER_KEY, 'pending-quiet');
  global.fetch = async function () { throw new Error('HTTP down'); };
  await run(worker, {
    HISTORY_BUCKET: b6,
    HISTORY_PROXY_URL: 'https://relay.test',
    RELAY_PRIMARY: binding(calls6, 'primary', function () { throw new Error('error code: 1042'); }),
    RELAY_SECONDARY: binding(calls6, 'secondary', function () { throw new Error('error code: 1042'); }),
  });
  assert(calls6.length === 2, 'both bindings tried, got ' + JSON.stringify(calls6));
  assert(!b6.store.has(DAY_KEY), 'no day file written when every relay fails');
  assert(b6.store.get(MARKER_KEY) === 'error', 'pending-quiet downgraded to error, got ' + b6.store.get(MARKER_KEY));

  section('7. Old configuration without bindings still works over HTTP');
  var b7 = makeBucket();
  var http7 = 0;
  global.fetch = async function () { http7++; return okResponse([ext(207, 'עפולה', '13:47:15')]); };
  await run(worker, { HISTORY_BUCKET: b7, HISTORY_PROXY_URL: 'https://relay.test' });
  assert(http7 === 1, 'HTTP relay used when no bindings are configured, got ' + http7);
  assert(lines(b7, DAY_KEY).length === 1, 'archived over HTTP, got ' + lines(b7, DAY_KEY).length);

  section('8. A completed window is still skipped without touching any relay');
  var calls8 = [];
  var b8 = makeBucket();
  b8.store.set(MARKER_KEY, '3');
  global.fetch = async function () { throw new Error('no relay should be called'); };
  await run(worker, {
    HISTORY_BUCKET: b8,
    HISTORY_PROXY_URL: 'https://relay.test',
    RELAY_PRIMARY: binding(calls8, 'primary', function () { throw new Error('no relay should be called'); }),
    RELAY_SECONDARY: binding(calls8, 'secondary', function () { throw new Error('no relay should be called'); }),
  });
  assert(calls8.length === 0, 'no relay called for a processed timeslot, got ' + JSON.stringify(calls8));
  assert(b8.store.get(MARKER_KEY) === '3', 'marker untouched');

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch(function (err) {
  console.error('FAIL unexpected: ' + (err && err.stack || err));
  process.exit(1);
});
