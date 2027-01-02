// Deployed Oref proxy workers: a coalesced upstream fetch must never poison a
// path. When the request that started an in-flight fetch ends before it
// settles, its promise can never settle (Workers drops the settlement), so any
// later request that joins it throws "This promise was created by a request
// that has since ended" and the endpoint answers 500 until the isolate is
// recycled. 2027-01-02: api2.redmap.me/api/alerts answered 500 for minutes
// while /api2/alerts on the same isolate stayed healthy.
// Run: node tests/live-inflight-poison.test.js
const fs = require('fs'), path = require('path'), assert = require('assert');
const ROOT = path.join(__dirname, '..');
const WORKERS = ['redmap-live-api', 'redmap-live-backup'];

function mockCaches() {
  return { default: { match: async () => undefined, put: async () => {} } };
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

const ALERTS = '[{"data":["תל אביב - מרכז"],"title":"ירי רקטות וטילים","category":1}]';

async function suite(worker) {
  // A fetch that hangs for the first caller (the "originator" whose request
  // ends) and succeeds for every later caller.
  let calls = 0, rejectFirst;
  const hung = new Promise((res, rej) => { rejectFirst = rej; });
  const fetchImpl = async () => {
    calls++;
    if (calls === 1) return hung; // never settles on its own
    return new Response(ALERTS, { status: 200 });
  };
  const get = load(worker, fetchImpl, mockCaches());

  const first = get('/api/alerts');
  await new Promise(r => setTimeout(r, 10));
  const second = get('/api/alerts'); // joins the in-flight fetch
  await new Promise(r => setTimeout(r, 10));

  // The originating request goes away: the runtime drops its settlement, which
  // reaches the waiting request as a rejected await.
  rejectFirst(new Error('This promise was created by a request that has since ended'));

  const [r1, r2] = await Promise.all([first, second]);
  assert.equal(r1.status, 500, worker + ': the originator still surfaces its own upstream failure');
  assert.equal(r2.status, 200, worker + ': a request that joined a dead fetch must retry itself, not 500');
  assert.equal(await r2.text(), ALERTS);
  assert(calls >= 2, worker + ': the joiner must fetch upstream itself');

  // The poisoned key must be gone: the next poll is a normal MISS.
  const third = await get('/api/alerts');
  assert.equal(third.status, 200, worker + ': the path must recover after the dead fetch');
  assert.equal(third.headers.get('X-Cache'), 'MISS');
}

(async () => {
  for (const w of WORKERS) await suite(w);
  console.log('live-inflight-poison: ok');
})().catch(e => { console.error('live-inflight-poison: FAIL -', e.message); process.exit(1); });
