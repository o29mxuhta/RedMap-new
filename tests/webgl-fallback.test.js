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
      return { style: {}, set textContent(v) {}, appendChild: function () {} };
    },
    head: { appendChild: function () {} },
    body: { appendChild: function () {}, classList: { contains: function () { return false; } } }
  };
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
  return { fb: sandbox.window.__redmapFallback, written: written };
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

// --- boundary rules ---
function mkSym() { return { color: { get: function () { return '#000'; } }, width: { get: function () { return 1; } }, opacity: { get: function () { return 1; } } }; }
var paintRules = [
  { dataLayer: 'boundaries', symbolizer: mkSym(), filter: function () { return true; } },
  { dataLayer: 'boundaries', symbolizer: mkSym(), filter: function () { return true; } },
  { dataLayer: 'roads', symbolizer: mkSym(), filter: function () { return true; } }
];
h.patchBoundaryRules(paintRules, false);
var f0 = paintRules[0].filter;
assert(f0(11, { props: { kind_detail: 2, adm0_l: 'ISR', adm0_r: 'LBN' } }) === false, 'ISR border dropped');
assert(f0(11, { props: { kind_detail: 2, adm0_l: 'EGY', adm0_r: 'PSE' } }) === true, 'foreign non-disputed kept');
assert(f0(11, { props: { kind_detail: 4, adm0_l: 'EGY', adm0_r: 'JOR' } }) === false, 'kind_detail > 2 dropped');
assert(f0(11, { props: { kind_detail: 2, disputed: 'yes', adm0_l: 'ISR', adm0_r: 'SYR' } }) === false, 'disputed dropped');
assert(paintRules[1].filter(11, { props: {} }) === false, 'extra boundary rules disabled');
assert(paintRules[2].filter(11, { props: {} }) === true, 'non-boundary rules untouched');
assert(JSON.stringify(paintRules[0].symbolizer.dash) === '[4,3]', 'dashed [4,3] like the WebGL style');
assert(paintRules[0].symbolizer.color.get() === '#8a8a8a', 'light foreign border color');
h.patchBoundaryRules(paintRules, true);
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

// --- attribution / banner ---
assert(h.attribution.indexOf('OpenStreetMap') !== -1, 'attribution credits OpenStreetMap');
assert(h.attribution.indexOf('Leaflet') === -1 && h.attribution.indexOf('Protomaps') === -1,
  'attribution carries no library links');
assert(h.bannerText.indexOf('WebGL') !== -1, 'banner explains the WebGL failure');

console.log('webgl-fallback: ' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
