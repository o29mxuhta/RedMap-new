// WebGL fallback: helpers exposed by web/webgl-fallback.js behave correctly —
// activation triggers, warm/dark flavors, the centered-label patch (incl. the
// missing-attribute crash workaround), the foreign-border filter, the zone-mesh
// zoom curve, geometry helpers and the minimal attribution. Runs the real file
// in a vm sandbox, not a text match.
// Run: node tests/webgl-fallback.test.js
var fs = require('fs');
var path = require('path');
var vm = require('vm');
var passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; } else { failed++; console.error('  FAIL: ' + m); } }

var src = fs.readFileSync(path.join(__dirname, '..', 'web', 'webgl-fallback.js'), 'utf8');

function loadFallback(opts) {
  opts = opts || {};
  var written = [];
  var canvasCtx = opts.webgl === false ? null : {}; // truthy context = WebGL OK
  var documentStub = {
    write: function (s) { written.push(s); },
    createElement: function (tag) {
      if (tag === 'canvas') return { getContext: function () { return canvasCtx; } };
      var el = { style: {}, _text: '', set textContent(v) { this._text = v; }, get textContent() { return this._text; }, appendChild: function () {} };
      els.push(el);
      return el;
    },
    head: { appendChild: function () {} },
    body: { appendChild: function () {}, classList: { contains: function () { return false; } } }
  };
  var els = [];
  var sandbox = {
    window: { WebGLRenderingContext: {} },
    document: documentStub,
    location: { search: opts.search || '' },
    URLSearchParams: URLSearchParams,
    console: console,
    setTimeout: setTimeout,
    fetch: function () { return { then: function () { return { catch: function () {} }; } }; }
  };
  sandbox.window.document = documentStub;
  sandbox.window.location = sandbox.location;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return { fb: sandbox.window.__redmapFallback, written: written, els: els };
}

// --- activation triggers ---
var a = loadFallback({ search: '?renderer=simple' });
assert(a.fb.active === true, 'fallback active with ?renderer=simple');
assert(a.fb.forced === true, 'forced flag set for ?renderer=simple');
assert(a.written.length === 3, 'bootstrap writes css + 2 js tags (got ' + a.written.length + ')');
assert(a.written[0].indexOf('leaflet.css') !== -1, 'first written tag is the leaflet css');
assert(a.written[1].indexOf('leaflet@1.9.4/dist/leaflet.js') !== -1, 'leaflet js written');
assert(a.written[2].indexOf('protomaps-leaflet') !== -1, 'protomaps-leaflet js written');

var b = loadFallback({ search: '' });
assert(b.fb.active === false, 'fallback inactive when WebGL works and no param');
assert(b.written.length === 0, 'no document.write when inactive');

var c = loadFallback({ search: '', webgl: false });
assert(c.fb.active === true, 'fallback active when WebGL context unavailable');

var d = loadFallback({ search: '?renderer=full' });
assert(d.fb.active === false, 'other renderer values do not trigger');

var h = a.fb.helpers;
assert(h.fallbackRequested('?renderer=simple') === true, 'helper: simple param');
assert(h.fallbackRequested('?x=1&renderer=simple&y=2') === true, 'helper: simple among params');
assert(h.fallbackRequested('') === false, 'helper: empty search');
assert(h.fallbackRequested('garbage%') === false, 'helper: malformed search does not throw');

// --- flavors ---
var lightBase = { water: '#80deea', earth: '#e2dfda', city_label: '#5c5c5c' };
var darkBase = { water: '#31353f', earth: '#1f1f1f' };
var fl = h.buildFlavor(lightBase, darkBase, false);
assert(fl.water === '#aad3df', 'warm light: water overridden');
assert(fl.earth === '#f5f0e8', 'warm light: earth overridden');
assert(fl.city_label === '#333333', 'warm light: city label color');
assert(fl.landcover && fl.landcover.forest.indexOf('rgba') === 0, 'warm light: landcover present');
var fd = h.buildFlavor(lightBase, darkBase, true);
assert(fd === darkBase, 'dark flavor is the stock dark object untouched');

// --- label rules ---
function FakeCentered(o) { this.options = o; this.centered = { symbolizer: { fill: { get: function () { return '#333'; } } } }; }
var fakeP = { CenteredTextSymbolizer: FakeCentered };
var rules = [
  { dataLayer: 'roads', symbolizer: {} },
  { dataLayer: 'places', minzoom: 9, symbolizer: { centered: { symbolizer: { fill: {}, lineHeight: {} } } } },
  { dataLayer: 'places', maxzoom: 8, symbolizer: { list: [{ radius: 2 }, { offsetX: 6, font: {} }] } }
];
h.patchLabelRules(fakeP, rules, { city_label: '#333333', city_label_halo: '#ffffff' });
var l9 = rules[1].symbolizer.centered.symbolizer;
assert(typeof l9.stroke === 'object' && typeof l9.stroke.get === 'function', 'z>=9 locality gets a stroke attr');
assert(l9.stroke.get() === '#ffffff', 'z>=9 locality stroke is the halo color');
assert(typeof l9.width === 'object' && l9.width.get() === 1, 'z>=9 locality gets width 1');
assert(rules[2].symbolizer instanceof FakeCentered, 'z<=8 locality dot+offset replaced with centered text');
assert(rules[2].symbolizer.options.width === 1 && rules[2].symbolizer.options.stroke === '#ffffff',
  'centered replacement carries halo stroke/width');
assert(rules[0].symbolizer && !rules[0].symbolizer.centered, 'roads rules untouched');

// --- zone-restricted settlement labels (2D fallback) ---
// place() receives world pixels at the label zoom: lng = x/(256*2^z)*360-180.
var zoneRing = [[34.0, 31.0], [35.0, 31.0], [35.0, 32.0], [34.0, 32.0], [34.0, 31.0]];
var placed = [];
function mkPlacer() { return { place: function (layout, geom, feature) { placed.push(feature.props.name); return [1]; } }; }
var zoneRules = [
  { dataLayer: 'places', minzoom: 9, symbolizer: mkPlacer() },
  { dataLayer: 'places', maxzoom: 8, symbolizer: mkPlacer() },
  { dataLayer: 'roads', symbolizer: mkPlacer() }
];
h.patchLabelRules({ CenteredTextSymbolizer: function () { this.place = mkPlacer().place; } }, zoneRules,
  { city_label: '#333', city_label_halo: '#fff' }, 'he', zoneRing);
function px(lng, lat, z) {
  var n = 256 * Math.pow(2, z);
  return { x: (lng + 180) / 360 * n,
    y: (1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2 * n };
}
function tryPlace(rule, name, kind, lng, lat, z) {
  placed.length = 0;
  var r = rule.symbolizer.place({ zoom: z }, [[px(lng, lat, z)]], { props: { name: name, kind: kind } });
  return !!r && placed.length === 1;
}
assert(tryPlace(zoneRules[0], 'In', 'locality', 34.5, 31.5, 10) === true, 'fallback z>=9: place inside the zone is labeled');
assert(tryPlace(zoneRules[0], 'Out', 'locality', 34.2, 30.5, 10) === false, 'fallback z>=9: place outside the zone is dropped');
assert(tryPlace(zoneRules[1], 'In', 'locality', 34.5, 31.5, 7) === true, 'fallback z<=8: place inside the zone is labeled');
assert(tryPlace(zoneRules[1], 'Out', 'locality', 33.5, 31.5, 7) === false, 'fallback z<=8: place outside the zone is dropped');
assert(tryPlace(zoneRules[0], 'Reg', 'region', 33.0, 31.5, 10) === true, 'fallback: region labels are not restricted');
assert(typeof zoneRules[2].symbolizer.place === 'function' && zoneRules[2].symbolizer.place.length === 3, 'fallback: non-places rules untouched');

// --- boundary rules ---
function mkSym() { return { color: { get: function () { return '#000'; } }, width: { get: function () { return 1; } }, opacity: { get: function () { return 1; } } }; }
var paintRules = [
  { dataLayer: 'boundaries', symbolizer: mkSym(), filter: function () { return true; } },
  { dataLayer: 'boundaries', symbolizer: mkSym(), filter: function () { return true; } },
  { dataLayer: 'roads', symbolizer: mkSym(), filter: function () { return true; } }
];
var fakeP = { LineSymbolizer: function (o) {
  this.color = { get: function () { return o.color; } };
  this.width = { get: function () { return o.width; } };
  this.opacity = { get: function () { return o.opacity; } };
  this.dash = o.dash;
} };
h.patchBoundaryRules(fakeP, paintRules, false);
var f0 = paintRules[0].filter;
assert(f0(11, { props: { kind_detail: 2, adm0_l: 'ISR', adm0_r: 'LBN' } }) === false, 'ISR border dropped');
assert(f0(11, { props: { kind_detail: 2, adm0_l: 'EGY', adm0_r: 'PSE' } }) === true, 'foreign non-disputed kept');
assert(f0(11, { props: { kind_detail: 4, adm0_l: 'EGY', adm0_r: 'JOR' } }) === false, 'kind_detail > 2 dropped');
assert(f0(11, { props: { kind_detail: 2, disputed: 'yes', adm0_l: 'ISR', adm0_r: 'SYR' } }) === false, 'disputed dropped');
assert(paintRules[1].filter(11, { props: {} }) === false, 'extra boundary rules disabled');
assert(paintRules[2].filter(11, { props: {} }) === true, 'non-boundary rules untouched');
assert(JSON.stringify(paintRules[0].symbolizer.dash) === '[4,3]', 'dashed [4,3] like the WebGL style');
assert(paintRules[0].symbolizer.color.get() === '#8a8a8a', 'light foreign border color');
h.patchBoundaryRules(fakeP, paintRules, true);
assert(paintRules[0].symbolizer.color.get() === '#b8b8b8', 'dark foreign border color');

// --- mesh paint curve ---
var m6 = h.meshPaint(false, 6), m8 = h.meshPaint(false, 8), m11 = h.meshPaint(false, 11);
assert(m6.color === '#9ca3af' && m8.color === '#9ca3af', 'light mesh color matches alerts-borders');
assert(h.meshPaint(true, 11).color === '#8f9aa8', 'dark mesh color matches alerts-borders');
assert(Math.abs(m8.weight - 1.3) < 1e-9 && Math.abs(m8.opacity - 0.47) < 1e-9, 'light z8 on curve');
assert(Math.abs(m11.weight - 1.9) < 1e-9 && Math.abs(m11.opacity - 0.68) < 1e-9, 'light z11 on curve');
assert(h.meshPaint(false, 5).weight === m6.weight, 'curve clamps below z6');
assert(h.meshPaint(false, 14).weight === m11.weight, 'curve clamps above z11');
assert(m11.weight * m11.opacity > h.meshPaint(true, 11).weight * h.meshPaint(true, 11).opacity,
  'dark mesh lighter than light (light-on-dark glow compensation)');
assert(m6.fill === false && m6.fillOpacity === 0, 'mesh never fills');

// --- veil / border paints ---
assert(h.veilPaint(false).fillOpacity === 0.16 && h.veilPaint(true).fillOpacity === 0.34, 'veil opacity per theme');
assert(h.borderPaints(false).casing.color === '#ffffff' && h.borderPaints(true).casing.color === '#000000',
  'border casing per theme');
assert(h.borderPaints(false).core.weight < h.borderPaints(false).casing.weight, 'core thinner than casing');

// --- geometry helpers ---
var sq = [[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]];
assert(h.pointInRing(2, 2, sq) === true, 'point inside ring');
assert(h.pointInRing(5, 2, sq) === false, 'point outside ring');
assert(h.pointInRing(-1, 2, sq) === false, 'point west of ring');
var ctr = h.ringCentroid(sq);
assert(ctr[0] === 2 && ctr[1] === 2, 'ring centroid');

// --- interior point for concave zones ---
// U-shaped (concave) zone: its vertex-average centroid sits in the notch,
// outside the polygon.
var uShape = [[0, 0], [4, 0], [4, 4], [3, 4], [3, 1], [1, 1], [1, 4], [0, 4], [0, 0]];
var uCtr = h.ringCentroid(uShape);
assert(h.insidePolygon(uCtr[0], uCtr[1], [uShape]) === false, 'concave centroid really is outside');
var ip = h.interiorPoint([uShape]);
assert(h.insidePolygon(ip[0], ip[1], [uShape]) === true, 'interiorPoint lands inside a concave zone');
var ip2 = h.interiorPoint([sq]);
assert(ip2[0] === 2 && ip2[1] === 2, 'interiorPoint keeps an inside centroid');
var holed = [sq, [[1, 1], [3, 1], [3, 3], [1, 3], [1, 1]]];
assert(h.insidePolygon(0.5, 0.5, holed) === true, 'inside exterior, outside hole');
assert(h.insidePolygon(2, 2, holed) === false, 'point in hole is not inside');
assert(h.insidePolygon(5, 2, holed) === false, 'point outside exterior is not inside');

// --- style-spec subset ---
var props = { fillColor: '#123456', kind: 'line' };
assert(h.evalExpr(['coalesce', ['get', 'missing'], '#951111'], {}) === '#951111', 'coalesce default');
assert(h.evalExpr(['coalesce', ['get', 'fillColor'], '#951111'], props) === '#123456', 'coalesce get');
assert(h.evalExpr(['get', 'kind'], props) === 'line', 'get');
assert(h.evalExpr('#abcdef', props) === '#abcdef', 'literal passes through');
assert(h.evalExpr(['literal', [3, 3]], props).join(',') === '3,3', 'literal array');
assert(h.filterMatch(['==', ['get', 'kind'], 'line'], props) === true, 'filter == match');
assert(h.filterMatch(['==', ['get', 'kind'], 'band'], props) === false, 'filter == miss');
assert(h.filterMatch(undefined, props) === true, 'no filter matches');
var lineSt = h.overlayStyle({ type: 'line', paint: { 'line-color': '#ff4444', 'line-width': 2.5, 'line-opacity': 0.8, 'line-dasharray': [10, 8] } })({ properties: {} });
assert(lineSt.color === '#ff4444' && lineSt.weight === 2.5 && lineSt.dashArray === '10 8' && lineSt.fill === false,
  'line style maps to leaflet incl. dashArray');
var fillSt = h.overlayStyle({ type: 'fill', paint: { 'fill-color': ['coalesce', ['get', 'fillColor'], '#951111'], 'fill-opacity': ['coalesce', ['get', 'fillOpacity'], 0.08] } })({ properties: props });
assert(fillSt.fillColor === '#123456' && fillSt.fillOpacity === 0.08 && fillSt.stroke === false,
  'fill style resolves per-feature expressions');
assert(h.isOverlayLayerDef({ type: 'fill', source: 'ellipse-overlays' }, { 'ellipse-overlays': { type: 'geojson' } }) === true,
  'ellipse overlay layer def recognised');
assert(h.isOverlayLayerDef({ type: 'heatmap', source: 'oref-heat' }, { 'oref-heat': { type: 'geojson' } }) === false,
  'heatmap layers are not rendered');
assert(h.isOverlayLayerDef({ type: 'fill', source: 'alerts-source' }, { 'alerts-source': { type: 'geojson' } }) === false,
  'alerts layers keep their dedicated renderer');

// --- slim-archive recovery ---
function fakePmtiles(failOn) {
  var calls = [];
  var lib = {
    FetchSource: function (url) {
      this.getBytes = function (offset, length, signal) {
        calls.push(url + ':' + offset);
        if (signal && signal.aborted) return Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        if (failOn === url) return Promise.reject(new Error('boom'));
        return Promise.resolve({ data: new ArrayBuffer(length), etag: 'x', cacheControl: '', expires: '' });
      };
    },
    PMTiles: function (source) { this.source = source; }
  };
  return { lib: lib, calls: calls };
}

var fp = fakePmtiles('https://slim.example/m.pmtiles');
var swapped = 0;
var rs = h.makeRecoveringSource(fp.lib, 'https://slim.example/m.pmtiles', 'https://orig.example/m.pmtiles', function () { swapped++; });
assert(typeof rs === 'object' && rs.source && rs.source.getKey() === 'https://slim.example/m.pmtiles', 'recovering source wraps slim url in a PMTiles instance');
rs = rs.source; // the PMTiles wrapper delegates getBytes to the recovering source
function step(fn) { return Promise.resolve().then(fn); }
var recoveryDone = step(function () {
  return rs.getBytes(0, 100).then(function () {
    assert(false, 'slim failure propagates to the caller');
  }, function (e) {
    assert(e.message === 'boom', 'first failure rejects the in-flight read');
  });
}).then(function () {
  return new Promise(function (r) { setTimeout(r, 0); }); // let the scheduled swap fire
}).then(function () {
  assert(swapped === 1, 'layer rebuild scheduled after swap');
  return rs.getBytes(0, 100);
}).then(function () {
  assert(fp.calls.join('|') === 'https://slim.example/m.pmtiles:0|https://orig.example/m.pmtiles:0',
    'later reads go to the original archive');
  var fp2 = fakePmtiles(null);
  var rs2 = h.makeRecoveringSource(fp2.lib, 'https://slim.example/m.pmtiles', 'https://orig.example/m.pmtiles').source;
  var ab = { aborted: true };
  return rs2.getBytes(0, 100, ab).then(function () {
    assert(false, 'abort must not swap archives');
  }, function (e) {
    assert(e.name === 'AbortError', 'aborted reads propagate without swapping');
    assert(fp2.calls.length === 1, 'abort does not touch the original archive');
  });
}).then(function () {
  assert(h.makeRecoveringSource(null, 'https://a.example/x.pmtiles', 'https://b.example/y.pmtiles') === 'https://a.example/x.pmtiles',
    'without pmtiles lib the plain url is used');
  assert(h.pmtilesOriginal === 'https://assets.redmap.dev/middle-east.pmtiles', 'original archive url recorded');
});

// --- attribution / banner ---
assert(h.attribution.indexOf('OpenStreetMap') !== -1, 'attribution credits OpenStreetMap');
assert(h.attribution.indexOf('Leaflet') === -1 && h.attribution.indexOf('Protomaps') === -1,
  'attribution carries no library links');
assert(h.bannerText.indexOf('WebGL') !== -1, 'banner explains the WebGL failure');
assert(h.bannerText.indexOf('\u2066WebGL\u2069') !== -1, 'banner isolates the Latin word so RTL text keeps its order');
h.installBanner(h.bannerText);
var bannerEl = a.els[a.els.length - 1];
assert(bannerEl.textContent.indexOf('\u2066WebGL\u2069') !== -1, 'the rendered banner element carries the bidi isolates');

recoveryDone.then(function () {
  console.log('webgl-fallback: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}, function (e) {
  failed++;
  console.error('  FAIL: recovery chain threw: ' + (e && e.message));
  console.log('webgl-fallback: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(1);
});
