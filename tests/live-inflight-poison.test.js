// Deployed Oref proxy workers: a coalesced upstream fetch must never poison a
// path. When the request that started an in-flight fetch ends before it
// settles, its promise can never settle (Workers drops the settlement), so any
// later request that joins it throws "This promise was created by a request
// that has since ended" and the endpoint answers 500 until the isolate is
// recycled. 2027-01-02: api2.redmap.me/api/alerts answered 500 for minutes
// while /api2/alerts on the same isolate stayed healthy.
//
// The same in-flight map has to stay honest in three more ways, so this file
// proves them too:
//   - polls that arrive while one upstream fetch runs must share it (coalescing)
//   - a dead shared fetch is replaced by ONE retry that every later poll joins,
//     not one upstream request per joining poll
//   - only the newest generation writes the edge cache, so a slow fetch that
//     started earlier cannot overwrite a fresher snapshot
// Run: node tests/live-inflight-poison.test.js
const fs = require('fs'), path = require('path'), assert = require('assert');
const ROOT = path.join(__dirname, '..');
const WORKERS = ['redmap-live-api', 'redmap-live-backup'];
const JOIN_TIMEOUT_MS = 5000; // matches INFLIGHT_JOIN_TIMEOUT_MS in the workers

const ALERTS = '[{"data":["תל אביב - מרכז"],"title":"ירי רקטות וטילים","category":1}]';
const ALERTS_OLD = '[{"data":["חיפה - מרכז"],"title":"ירי רקטות וטילים","category":1}]';

function mockCaches() {
  const store = new Map();
  return {
    store,
    default: {
      match: async key => (store.has(key) ? new Response(store.get(key), { status: 200 }) : undefined),
      put: async (key, resp) => { store.set(key, await resp.text()); },
    },
  };
}

function load(worker, fetchImpl, caches) {
  const src = fs.readFileSync(path.join(ROOT, 'workers', worker, 'worker.js'), 'utf8');
  let handler;
  const g = { addEventListener: (t, fn) => { handler = fn; } };
  new Function('addEventListener', 'fetch', 'Response', 'Headers', 'URL', 'TextDecoder', 'caches', src + ';')(
    g.addEventListener, fetchImpl, Response, Headers, URL, TextDecoder, caches
  );
  return (p, qs = '') => {
    let r; const pending = [];
    handler({
      request: new Request('https://api2.redmap.me' + p + qs, { headers: { Origin: 'https://redmap.me' } }),
      respondWith: x => { r = x; },
      waitUntil: p2 => { pending.push(Promise.resolve(p2)); },
    });
    return r.then(async resp => { await Promise.all(pending); return resp; });
  };
}

const tick = (ms = 10) => new Promise(r => setTimeout(r, ms));

// The 2027-01-02 failure, plus the coalescing the fix must not lose.
async function poisonSuite(worker) {
  let calls = 0, rejectFirst;
  const hung = new Promise((res, rej) => { rejectFirst = rej; });
  const fetchImpl = async () => {
    calls++;
    if (calls === 1) return hung; // the originator's fetch: never settles on its own
    return new Response(ALERTS, { status: 200 });
  };
  const caches = mockCaches();
  const get = load(worker, fetchImpl, caches);

  const first = get('/api/alerts');   // originator: starts upstream fetch #1
  await tick();
  const second = get('/api/alerts');  // joins the in-flight fetch
  const third = get('/api/alerts');   // joins it too
  await tick();
  assert.equal(calls, 1, worker + ': concurrent polls must share ONE upstream fetch');

  // The originating request goes away: the runtime drops its settlement, which
  // reaches every waiting request as a rejected await.
  rejectFirst(new Error('This promise was created by a request that has since ended'));

  const [r1, r2, r3] = await Promise.all([first, second, third]);
  assert.equal(r1.status, 500, worker + ': the originator still surfaces its own upstream failure');
  assert.equal(r2.status, 200, worker + ': a request that joined a dead fetch must retry itself, not 500');
  assert.equal(r3.status, 200, worker + ': every joining poll recovers, not just the first');
  assert.equal(await r2.text(), ALERTS);
  assert.equal(calls, 2, worker + ': the joiners must share ONE coalesced retry, not fan out upstream');
  assert.equal(caches.store.size, 1, worker + ': the retry must write the recovered snapshot to the edge cache');

  // The poisoned key is gone and the recovered snapshot is what the cache serves.
  const fourth = await get('/api/alerts');
  assert.equal(fourth.status, 200, worker + ': the path must stay healthy after the dead fetch');
  assert.equal(fourth.headers.get('X-Cache'), 'HIT', worker + ': a later poll must be served from the edge cache');
  assert.equal(await fourth.text(), ALERTS);
  assert.equal(calls, 2, worker + ': a cached poll must not reach upstream again');
}

// A fetch that started earlier must not overwrite the fresher snapshot that a
// later generation already cached.
async function staleWriteSuite(worker) {
  let calls = 0, resolveFirst;
  const slow = new Promise(res => { resolveFirst = res; });
  const fetchImpl = async () => {
    calls++;
    if (calls === 1) return slow; // slow originator: still running when the retry lands
    return new Response(ALERTS, { status: 200 });
  };
  const caches = mockCaches();
  const get = load(worker, fetchImpl, caches);

  const slowPoll = get('/api/alerts'); // generation 1
  await tick();
  const freshPoll = get('/api/alerts'); // generation 2 after the join timeout
  await tick(JOIN_TIMEOUT_MS + 500);
  const fresh = await freshPoll;
  assert.equal(fresh.status, 200, worker + ': the replacement fetch must answer 200');
  assert.equal(await fresh.text(), ALERTS, worker + ': the replacement fetch owns the fresh snapshot');
  assert.equal(caches.store.size, 1, worker + ': the fresher snapshot must reach the edge cache');

  // The old fetch finally lands. Its snapshot is stale and must not be cached.
  resolveFirst(new Response(ALERTS_OLD, { status: 200 }));
  const stale = await slowPoll;
  assert.equal(stale.status, 200, worker + ': the slow request still answers with what it fetched');
  assert.equal(await stale.text(), ALERTS_OLD, worker + ': it answers with its own (older) snapshot');
  assert.equal(caches.store.values().next().value, ALERTS,
    worker + ': a slow, older fetch must never replace the fresher cached snapshot');
}

(async () => {
  for (const w of WORKERS) {
    await poisonSuite(w);
    await staleWriteSuite(w);
  }
  console.log('live-inflight-poison: ok');
})().catch(e => { console.error('live-inflight-poison: FAIL -', e.message); process.exit(1); });
