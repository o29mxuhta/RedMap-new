// PWA: the site is installable and the service worker can never come between a
// user and the alert feed. Reads the real files, decodes the real icons, and
// runs web/sw.js in a vm sandbox against a stub CacheStorage, so the fetch
// handler is exercised rather than text-matched.
// Run: node tests/pwa.test.js
var fs = require('fs');
var path = require('path');
var vm = require('vm');
var zlib = require('zlib');

var passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; } else { failed++; console.error('  FAIL: ' + m); } }

var ROOT = path.join(__dirname, '..');
var ORIGIN = 'https://redmap.me';
function webFile(name) { return path.join(ROOT, 'web', name); }

// ---------------------------------------------------------------- PNG decode
// Enough of the format for our own icons: 8-bit, non-interlaced, any channel
// count. Used to prove the maskable safe zone and icon opacity from the bytes.
function decodePng(buf) {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) {
    throw new Error('not a PNG');
  }
  var pos = 8, width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0, idat = [];
  while (pos + 8 <= buf.length) {
    var len = buf.readUInt32BE(pos);
    var type = buf.toString('ascii', pos + 4, pos + 8);
    var data = buf.slice(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  if (bitDepth !== 8 || interlace !== 0) throw new Error('unsupported PNG encoding');
  var channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error('unsupported color type ' + colorType);
  var raw = zlib.inflateSync(Buffer.concat(idat));
  var stride = width * channels;
  var out = Buffer.alloc(height * stride);
  var prev = Buffer.alloc(stride);
  var off = 0;
  for (var y = 0; y < height; y++) {
    var filter = raw[off++];
    var cur = Buffer.from(raw.slice(off, off + stride));
    off += stride;
    for (var x = 0; x < stride; x++) {
      var a = x >= channels ? cur[x - channels] : 0;
      var b = prev[x];
      var c = x >= channels ? prev[x - channels] : 0;
      var v = cur[x];
      if (filter === 1) v = (v + a) & 0xff;
      else if (filter === 2) v = (v + b) & 0xff;
      else if (filter === 3) v = (v + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        var p = a + b - c;
        var pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v = (v + (pa <= pb && pa <= pc ? a : (pb <= pc ? b : c))) & 0xff;
      } else if (filter !== 0) throw new Error('bad filter ' + filter);
      cur[x] = v;
    }
    cur.copy(out, y * stride);
    prev = cur;
  }
  return { width: width, height: height, channels: channels, data: out };
}

function pixel(img, x, y) {
  var i = (y * img.width + x) * img.channels;
  return [img.data[i], img.data[i + 1], img.data[i + 2], img.channels === 4 ? img.data[i + 3] : 255];
}

// ------------------------------------------------------------------ manifest
var manifest = null;
try {
  manifest = JSON.parse(fs.readFileSync(webFile('manifest.webmanifest'), 'utf8'));
} catch (e) {
  console.error('  FAIL: web/manifest.webmanifest is not valid JSON: ' + e.message);
}
assert(manifest, 'manifest.webmanifest parses as JSON');

if (manifest) {
  assert(/RedMap/.test(manifest.name || ''), 'name carries the RedMap brand');
  assert(/[\u0590-\u05FF]/.test(manifest.name || ''), 'name is in Hebrew');
  assert(manifest.short_name === 'RedMap', 'short_name is RedMap (got ' + manifest.short_name + ')');
  assert(manifest.start_url === '/', 'start_url is /');
  assert(manifest.scope === '/', 'scope is /');
  assert(manifest.display === 'standalone', 'display is standalone (got ' + manifest.display + ')');
  assert(manifest.lang === 'he', 'lang is he');
  assert(manifest.dir === 'rtl', 'dir is rtl');
  assert(/^#[0-9a-f]{6}$/i.test(manifest.theme_color || ''), 'theme_color is a hex colour');
  assert(/^#[0-9a-f]{6}$/i.test(manifest.background_color || ''), 'background_color is a hex colour');
  // Chrome's install criteria: a 192 and a 512 icon, both readable.
  assert(Array.isArray(manifest.icons) && manifest.icons.length >= 4, 'manifest lists at least 4 icons');

  var byPurpose = { any: {}, maskable: {} };
  manifest.icons.forEach(function (icon) {
    var purposes = String(icon.purpose || 'any').split(/\s+/);
    purposes.forEach(function (purpose) {
      if (byPurpose[purpose]) byPurpose[purpose][icon.sizes] = icon;
    });
    var file = webFile(icon.src.replace(/^\//, ''));
    assert(fs.existsSync(file), 'icon file exists: ' + icon.src);
    if (!fs.existsSync(file)) return;
    var img = decodePng(fs.readFileSync(file));
    assert(img.width === parseInt(icon.sizes, 10) && img.height === parseInt(icon.sizes, 10),
      icon.src + ' is really ' + icon.sizes + ' (got ' + img.width + 'x' + img.height + ')');
    assert(icon.type === 'image/png', icon.src + ' is declared image/png');
  });
  assert(byPurpose.any['192x192'], 'a 192x192 "any" icon is declared');
  assert(byPurpose.any['512x512'], 'a 512x512 "any" icon is declared');
  assert(byPurpose.maskable['192x192'], 'a 192x192 maskable icon is declared');
  assert(byPurpose.maskable['512x512'], 'a 512x512 maskable icon is declared');

  // A maskable icon is cropped to a circle of 80% of its width, so everything
  // that matters has to sit inside that circle or it gets cut on a launcher.
  ['192x192', '512x512'].forEach(function (sizes) {
    var icon = byPurpose.maskable[sizes];
    if (!icon) return;
    var img = decodePng(fs.readFileSync(webFile(icon.src.replace(/^\//, ''))));
    var cx = img.width / 2, cy = img.height / 2;
    var safe = img.width * 0.4;
    var background = pixel(img, 0, 0);
    var outside = 0, translucent = 0, drawn = 0;
    for (var y = 0; y < img.height; y++) {
      for (var x = 0; x < img.width; x++) {
        var px = pixel(img, x, y);
        if (px[3] !== 255) translucent++;
        if (px[0] === background[0] && px[1] === background[1] && px[2] === background[2]) continue;
        drawn++;
        var dx = x + 0.5 - cx, dy = y + 0.5 - cy;
        if (Math.sqrt(dx * dx + dy * dy) > safe) outside++;
      }
    }
    assert(translucent === 0, icon.src + ' is fully opaque (iOS/Android paint transparency black)');
    assert(drawn > img.width, icon.src + ' actually draws the logo');
    assert(outside === 0, icon.src + ' keeps the logo inside the 40% maskable safe circle (' + outside + ' px outside)');
  });

  // The Apple touch icon is the same story: iOS paints transparency black.
  var touch = decodePng(fs.readFileSync(webFile('icon-180.png')));
  var touchTranslucent = 0;
  for (var ty = 0; ty < touch.height; ty++) {
    for (var tx = 0; tx < touch.width; tx++) {
      if (pixel(touch, tx, ty)[3] !== 255) touchTranslucent++;
    }
  }
  assert(touchTranslucent === 0, 'icon-180.png is fully opaque for iOS');
}

// ------------------------------------------------------------------ the pages
var indexHtml = fs.readFileSync(webFile('index.html'), 'utf8');
var aboutHtml = fs.readFileSync(webFile('about.html'), 'utf8');

assert(/<link rel="manifest" href="\/manifest\.webmanifest">/.test(indexHtml), 'index.html links the manifest');
assert(/<link rel="manifest" href="\/manifest\.webmanifest">/.test(aboutHtml), 'about.html links the manifest');
assert(/<link rel="apple-touch-icon" href="\/icon-180\.png">/.test(indexHtml), 'index.html has an apple-touch-icon');
assert(/<meta name="apple-mobile-web-app-capable" content="yes">/.test(aboutHtml), 'about.html opts into iOS standalone too');
assert(/<meta name="apple-mobile-web-app-capable" content="yes">/.test(indexHtml), 'index.html opts into iOS standalone');
assert(/<meta name="mobile-web-app-capable" content="yes">/.test(indexHtml), 'index.html declares mobile-web-app-capable');
assert(/<meta name="apple-mobile-web-app-title" content="RedMap">/.test(indexHtml), 'iOS home-screen title is RedMap');
assert(/<meta name="theme-color" content="#1a1a2e">/.test(indexHtml), 'theme-color meta is still present');

// Registration must happen after load, so installing the worker never competes
// with the alert feed for bandwidth or main-thread time.
var registerAt = indexHtml.indexOf("navigator.serviceWorker.register");
assert(registerAt !== -1, 'index.html registers the service worker');
assert(indexHtml.indexOf('serviceWorker.register') === indexHtml.lastIndexOf('serviceWorker.register'),
  'index.html registers the service worker exactly once');
if (registerAt !== -1) {
  // The block that owns the call: back to the nearest <script>, forward to </script>.
  var blockStart = indexHtml.lastIndexOf('<script>', registerAt);
  var blockEnd = indexHtml.indexOf('</script>', registerAt);
  var block = indexHtml.slice(blockStart, blockEnd);
  assert(blockStart !== -1 && blockEnd > registerAt, 'the registration call sits inside a script block');
  assert(/addEventListener\('load'/.test(block), 'the worker is registered on window load');
  assert(/register\('\/sw\.js'/.test(block), 'the worker is registered from /sw.js');
  assert(/updateViaCache: 'none'/.test(block), 'registration bypasses the HTTP cache for sw.js');
  assert(indexHtml.indexOf(block) > indexHtml.indexOf('<div id="map">'), 'registration sits at the end of the page');
}

// Alerts are never fetched from a same-origin path, so the worker's origin
// check alone would already keep them out; this locks that in.
assert(!/fetch\(['"]\/api/.test(indexHtml), 'index.html does not fetch alerts from a same-origin /api path');
assert(!/fetch\(['"]\//.test(indexHtml.replace(/fetch\(['"]\/(locations_polygons\.json|cities\.json|oref_points\.json|mixkit[^'"]*)/g, '')),
  'every remaining fetch() target in index.html is a static asset or another origin');

// ------------------------------------------------------- the service worker
var swSource = fs.readFileSync(webFile('sw.js'), 'utf8');

function basicResponse(body, init) {
  var response = new Response(body, init || { status: 200 });
  // Real service workers see same-origin responses as type 'basic'.
  Object.defineProperty(response, 'type', { value: 'basic', configurable: true });
  // The body is kept where a test can read it after the stream is consumed.
  Object.defineProperty(response, '_text', { value: String(body), configurable: true });
  return response;
}

function SandboxRequest(input, init) {
  init = init || {};
  var url = typeof input === 'string' ? input : (input && input.url) || String(input);
  this.url = new URL(url, ORIGIN).href;
  this.method = String(init.method || (input && input.method) || 'GET').toUpperCase();
  this.mode = init.mode || (input && input.mode) || 'cors';
  this.cache = init.cache || (input && input.cache) || 'default';
  this.headers = new Headers(init.headers || (input && input.headers) || {});
}

function makeCaches(seed) {
  var stores = new Map();
  if (seed) {
    Object.keys(seed).forEach(function (name) {
      var entries = new Map();
      Object.keys(seed[name]).forEach(function (url) { entries.set(new URL(url, ORIGIN).href, seed[name][url]); });
      stores.set(name, entries);
    });
  }
  function storeFor(name) {
    if (!stores.has(name)) stores.set(name, new Map());
    return stores.get(name);
  }
  var caches = {
    open: function (name) {
      var entries = storeFor(name);
      return Promise.resolve({
        add: function (request) {
          var key = new URL(typeof request === 'string' ? request : request.url, ORIGIN).href;
          return caches._fetch(request).then(function (response) {
            if (!response || !response.ok) throw new Error('add failed: ' + key);
            entries.set(key, response);
          });
        },
        put: function (request, response) {
          var key = new URL(typeof request === 'string' ? request : request.url, ORIGIN).href;
          entries.set(key, response);
          return Promise.resolve();
        },
        match: function (request, options) { return caches.match(request, options); }
      });
    },
    keys: function () { return Promise.resolve(Array.from(stores.keys())); },
    delete: function (name) { return Promise.resolve(stores.delete(name)); },
    match: function (request, options) {
      var url = new URL(typeof request === 'string' ? request : request.url, ORIGIN);
      var ignoreSearch = options && options.ignoreSearch;
      var found;
      stores.forEach(function (entries) {
        if (found) return;
        entries.forEach(function (response, key) {
          if (found) return;
          var keyUrl = new URL(key);
          var same = ignoreSearch
            ? keyUrl.origin === url.origin && keyUrl.pathname === url.pathname
            : keyUrl.href === url.href;
          if (same) found = response;
        });
      });
      return Promise.resolve(found);
    },
    _entries: function (name) { return storeFor(name); },
    _fetch: function (request) { return caches._fetchImpl(request); },
    _fetchImpl: null
  };
  return caches;
}

function loadWorker(options) {
  options = options || {};
  var listeners = {};
  var caches = options.caches || makeCaches(options.seed);
  var calls = { fetch: [], skipWaiting: 0, claim: 0 };
  var fetchImpl = options.fetch || function () { return Promise.resolve(basicResponse('network')); };
  caches._fetchImpl = function (request) { return fetchImpl(request); };
  // The worker calls the global fetch; inside the sandbox that is the stub.
  var sandboxFetch = function (request) { return fetchImpl(request); };

  var self = {
    location: { origin: ORIGIN, href: ORIGIN + '/sw.js' },
    addEventListener: function (type, handler) { listeners[type] = handler; },
    skipWaiting: function () { calls.skipWaiting++; return Promise.resolve(); },
    clients: { claim: function () { calls.claim++; return Promise.resolve(); } }
  };

  var sandbox = {
    self: self,
    caches: caches,
    Request: SandboxRequest,
    Response: Response,
    fetch: sandboxFetch,
    Headers: Headers,
    URL: URL,
    Promise: Promise,
    console: console
  };
  vm.createContext(sandbox);
  vm.runInContext(swSource, sandbox);

  function request(url, init) {
    init = init || {};
    return new SandboxRequest(new URL(url, ORIGIN).href, init);
  }

  // Returns the promise the worker handed to respondWith, or null when it let
  // the request through untouched.
  function dispatch(req) {
    var responded = null;
    var extended = [];
    var event = {
      request: req,
      respondWith: function (p) { responded = p; },
      // Real fetch events can extend their lifetime for cache writes.
      waitUntil: function (p) { extended.push(p); }
    };
    listeners.fetch(event);
    if (responded && responded.then) {
      responded = responded.then(function (response) {
        return Promise.all(extended).then(function () { return response; });
      });
    }
    return responded;
  }

  function lifecycle(type) {
    var pending = null;
    var event = { waitUntil: function (p) { pending = p; } };
    listeners[type](event);
    return pending;
  }

  return { listeners: listeners, caches: caches, calls: calls, fetchImpl: fetchImpl, request: request, dispatch: dispatch, lifecycle: lifecycle };
}

// Alert requests: the worker must not touch any of them.
var worker = loadWorker({});
var alertRequests = [
  ['same-origin /api/alerts', '/api/alerts?_=1'],
  ['same-origin /api2/alerts', '/api2/alerts'],
  ['same-origin /api alone', '/api'],
  ['live feed api2.redmap.me', 'https://api2.redmap.me/api/alerts'],
  ['history feed history.redmap.me', 'https://history.redmap.me/api/day-history?date=2027-01-02'],
  ['backup feed api.redmap.me', 'https://api.redmap.me/api/alerts'],
  ['dev live feed', 'https://redmap-live-api-dev.xanaxmap.workers.dev/api/alerts'],
  ['analytics POST', '/api/analytics?action=track']
];
alertRequests.forEach(function (pair) {
  var req = worker.request(pair[1], pair[0] === 'analytics POST' ? { method: 'POST' } : {});
  assert(worker.dispatch(req) === null, 'not intercepted: ' + pair[0]);
});

// Map tiles and third-party assets are cross-origin, and a range read is never
// cacheable.
assert(worker.dispatch(worker.request('https://assets.redmap.dev/middle-east.pmtiles')) === null, 'not intercepted: map tiles');
assert(worker.dispatch(worker.request('https://unpkg.com/maplibre-gl@4/dist/maplibre-gl.js')) === null, 'not intercepted: CDN script');
assert(worker.dispatch(worker.request('/big.bin', { headers: { range: 'bytes=0-1023' } })) === null, 'not intercepted: range request');
assert(worker.dispatch(worker.request('/sw.js')) === null, 'not intercepted: the worker itself');
assert(worker.dispatch(worker.request('/', { method: 'POST' })) === null, 'not intercepted: non-GET');

// Static assets: network-first, and the successful response is kept.
var calls = [];
worker = loadWorker({
  fetch: function (req) {
    calls.push(req.url);
    return Promise.resolve(basicResponse('body of ' + req.url, { status: 200 }));
  }
});
var pending = worker.dispatch(worker.request('/i18n.js'));
assert(!!pending, 'intercepted: same-origin static asset');
pending.then(function (response) {
  assert(calls.length === 1, 'static asset was fetched from the network');
  assert(/body of https:\/\/redmap\.me\/i18n\.js/.test(response._text || ''), 'the network response is returned as-is');

  return new Promise(function (r) { setTimeout(r, 0); }).then(function () {
    assert(worker.caches._entries('redmap-shell-v3').has(ORIGIN + '/i18n.js'), 'the fetched asset was cached');

    // Offline: the cached copy answers instead of failing. (The cached entry is
    // a clone, so its status is what proves the cache answered.)
    return worker.lifecycle('install').then(function () {
      return worker.dispatch(worker.request('/', { mode: 'navigate' }));
    }).then(function () {
      return new Promise(function (r) { setTimeout(r, 0); });
    });
  }).then(function () {
    var offlineWorker = loadWorker({
      caches: worker.caches,
      fetch: function () { return Promise.reject(new Error('offline')); }
    });
    return offlineWorker.dispatch(offlineWorker.request('/i18n.js')).then(function (cached) {
      assert(cached && cached.status === 200, 'offline: the cached asset is served');

      // A navigation with a flag query still lands on the cached shell.
      return offlineWorker.dispatch(offlineWorker.request('/?f-log', { mode: 'navigate' }));
    }).then(function (shell) {
      assert(shell && shell.status === 200, 'offline navigation falls back to the cached shell');
      return offlineWorker.dispatch(offlineWorker.request('/unknown-route', { mode: 'navigate' }));
    }).then(function (unknownRoute) {
      // A deep link offline still gets the app shell, not a dead end.
      assert(unknownRoute && unknownRoute.status === 200, 'offline deep link falls back to the app shell');
      return offlineWorker.dispatch(offlineWorker.request('/unknown-asset.js'));
    }).then(function (miss) {
      assert(miss && miss.status === 503, 'offline asset request returns 503 instead of throwing');
    });
  });
}).then(function () {
  // A non-200 answer must not be cached.
  var failing = loadWorker({
    fetch: function (req) { return Promise.resolve(basicResponse('missing', { status: 404 })); }
  });
  return failing.dispatch(failing.request('/gone.js')).then(function (response) {
    assert(response.status === 404, 'a 404 is passed through');
    return new Promise(function (r) { setTimeout(r, 0); });
  }).then(function () {
    assert(!failing.caches._entries('redmap-shell-v3').has(ORIGIN + '/gone.js'), 'a 404 is not cached');
  });
}).then(function () {
  // A query variant of the page is not worth a 400 KB cache entry.
  var variant = loadWorker({
    fetch: function () { return Promise.resolve(basicResponse('page', { status: 200 })); }
  });
  return variant.dispatch(variant.request('/?renderer=simple', { mode: 'navigate' })).then(function () {
    return new Promise(function (r) { setTimeout(r, 0); });
  }).then(function () {
    assert(!variant.caches._entries('redmap-shell-v3').has(ORIGIN + '/?renderer=simple'), 'query variants are not cached');
  });
}).then(function () {
  // install: precaches what it can, survives a missing file, activates at once.
  var seed = { 'redmap-shell-v2': { '/old.js': basicResponse('old') } };
  var installer = loadWorker({
    seed: seed,
    fetch: function (req) {
      var target = typeof req === 'string' ? req : req.url;
      if (/icon-512\.png$/.test(target)) return Promise.resolve(basicResponse('x', { status: 404 }));
      return Promise.resolve(basicResponse('x', { status: 200 }));
    }
  });
  return installer.lifecycle('install').then(function () {
    var entries = installer.caches._entries('redmap-shell-v3');
    assert(entries.has(ORIGIN + '/manifest.webmanifest'), 'install precaches the manifest');
    // Precaching the 400 KB page would race the alert feed on a slow link.
    assert(!entries.has(ORIGIN + '/'), 'install does not precache the page itself');
    assert(entries.has(ORIGIN + '/icon-maskable-512.png'), 'install precaches the maskable icon');
    assert(!entries.has(ORIGIN + '/icon-512.png'), 'a missing precache file is skipped, not fatal');
    assert(installer.calls.skipWaiting === 1, 'install activates the new worker immediately');
  }).then(function () {
    return installer.lifecycle('activate');
  }).then(function () {
    assert(!installer.caches._entries('redmap-shell-v2').size, 'activate drops the previous cache');
    assert(installer.caches._entries('redmap-shell-v3').size > 0, 'activate keeps the current cache');
    assert(installer.calls.claim === 1, 'activate claims open clients');
  });
}).then(function () {
  console.log('pwa: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}, function (e) {
  failed++;
  console.error('  FAIL: worker harness threw: ' + (e && e.stack || e));
  console.log('pwa: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(1);
});
