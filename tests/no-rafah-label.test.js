// Settlement labels outside the alert-zone area (Rafah, Gaza, Khan Yunis...) are not
// shown; labels inside it are. Runs the real customizeBasemapLayers with filters in
// the basemap's legacy form, checks they become expressions with a 'within' on the
// zone outline, and evaluates that against real place coordinates read from the
// production PMTiles file on 2026-12-06.
// Run: node tests/no-rafah-label.test.js
var fs = require('fs');
var path = require('path');
var vm = require('vm');
var passed = 0, failed = 0;
function assert(c, m) { if (c) { passed++; } else { failed++; console.error('  FAIL: ' + m); } }
var html = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'), 'utf8');
var ringsSrc = html.match(/var ISRAEL_ZONE_RINGS = (\[\[\[[\s\S]*?\]\]\]);/)[1];
var scaleStart = html.indexOf('function scaleWidthExpr(');
var scaleEnd = html.indexOf('\n  }', scaleStart) + 4;
var start = html.indexOf('function customizeBasemapLayers(');
var end = html.indexOf('function buildMapStyle(', start);
var sandbox = { console: console, JSON: JSON, basemaps: { themes: { light: {}, black: {} } },
  FOCUS_GEOJSON: { type: 'FeatureCollection', features: [] } };
vm.createContext(sandbox);
vm.runInContext('var ISRAEL_ZONE_RINGS = ' + ringsSrc + ';\n' + html.slice(scaleStart, scaleEnd) + '\n' +
  html.slice(start, end) + '\nthis.customizeBasemapLayers = customizeBasemapLayers;', sandbox);

function pip(ring, lon, lat) {
  var ins = false;
  for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    var xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) ins = !ins;
  }
  return ins;
}
function ev(f, p, pt) {
  if (!Array.isArray(f)) return f;
  var op = f[0];
  if (op === 'all') return f.slice(1).every(function (x) { return ev(x, p, pt); });
  if (op === 'get') return p[f[1]];
  if (op === 'literal') return f[1];
  if (op === '==') return ev(f[1], p, pt) === ev(f[2], p, pt);
  if (op === 'in') return ev(f[2], p, pt).indexOf(ev(f[1], p, pt)) !== -1;
  if (op === 'within') return f[1].coordinates.some(function (poly) { return pip(poly[0], pt[0], pt[1]); });
  throw new Error('unsupported op ' + op);
}
var input = [
  { id: 'places_subplace', type: 'symbol', source: 'protomaps', 'source-layer': 'places',
    filter: ['in', 'kind', 'neighbourhood', 'macrohood'], layout: { 'text-field': ['get', 'name'] }, paint: {} },
  { id: 'places_region', type: 'symbol', source: 'protomaps', 'source-layer': 'places',
    filter: ['==', 'kind', 'region'], layout: { 'text-field': ['get', 'name'] }, paint: {} },
  { id: 'places_locality', type: 'symbol', source: 'protomaps', 'source-layer': 'places',
    filter: ['==', 'kind', 'locality'], layout: { 'text-field': ['get', 'name'] }, paint: {} },
  { id: 'places_country', type: 'symbol', source: 'protomaps', 'source-layer': 'places',
    filter: ['==', 'kind', 'country'], layout: { 'text-field': ['get', 'name'] }, paint: {} }
];
var out = sandbox.customizeBasemapLayers(JSON.parse(JSON.stringify(input)), true, { earth: '#111' });
function layer(id) { return out.filter(function (x) { return x.id === id; })[0]; }
var loc = layer('places_locality'), sub = layer('places_subplace');
assert(JSON.stringify(layer('places_region').filter) === JSON.stringify(input[1].filter), 'region labels untouched');
assert(JSON.stringify(layer('places_country').filter) === JSON.stringify(input[3].filter), 'country labels untouched');
assert(JSON.stringify(loc.filter).indexOf('"within"') !== -1, 'locality filter has within');
assert(loc.filter.every(function (x, i) { return i === 0 || Array.isArray(x); }), 'locality filter is pure expression form');
// [lon, lat, label, expected shown] -- coordinates from the PMTiles places layer
var cases = [
  [34.26, 31.28, 'Rafah', false], [34.46, 31.51, 'Gaza', false], [34.31, 31.34, 'Khan Yunis', false],
  [34.48, 31.53, 'Jabalia', false], [34.54, 31.54, 'Beit Hanoun', false], [34.35, 31.42, 'Deir el-Balah', false],
  [34.78, 32.09, 'Tel Aviv', true], [34.65, 31.80, 'Ashdod', true], [34.60, 31.53, 'Sderot', true],
  [34.79, 31.25, 'Beersheba', true], [35.00, 32.82, 'Haifa', true], [34.44, 31.30, 'Maggen', true],
  [34.34, 31.24, 'Sufa', true], [34.52, 31.61, 'Zikim', true], [34.54, 31.57, 'Netiv HaAsara', true],
  [35.03, 32.31, 'Tulkarm (inside zone area)', true],
  [35.93, 31.95, 'Amman', false], [31.2, 30.0, 'Cairo', false]
];
cases.forEach(function (c) {
  [loc, sub].forEach(function (l) {
    var shown = ev(l.filter, { kind: l.id === 'places_locality' ? 'locality' : 'neighbourhood' }, [c[0], c[1]]);
    assert(shown === c[3], l.id + ': ' + c[2] + (c[3] ? ' shown' : ' hidden'));
  });
});
// Wrong place kinds must not pass a settlement layer, even inside the zone.
[[loc, ['region', 'country', 'neighbourhood', 'macrohood']], [sub, ['locality', 'region', 'country']]].forEach(function (pair) {
  pair[1].forEach(function (kind) {
    assert(ev(pair[0].filter, { kind: kind }, [34.78, 32.09]) === false,
      pair[0].id + ': kind ' + kind + ' inside the zone is hidden');
  });
});
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
