/*
 * webgl-fallback.js — 2D-canvas fallback map for browsers where MapLibre's
 * WebGL map cannot start (driver/GPU failure, blocked context), plus a manual
 * test mode via ?renderer=simple.
 *
 * What it does when active:
 *   - Loads Leaflet + protomaps-leaflet from unpkg (same CDN the page already
 *     uses for maplibre/pmtiles; no API keys, tiles stay self-hosted PMTiles).
 *   - Replaces the map with a Leaflet canvas map that renders the SAME PMTiles
 *     basemap with the SAME warm light flavor / stock dark flavor, the Israel
 *     border drawn from locations_polygons.json `_border` (casing + core, like
 *     the MapLibre map), the dimmed-surroundings veil, the zone mesh, and the
 *     alert overlays.
 *   - Installs a small maplibregl-compatible shim (createMap + Marker/Popup/
 *     LngLat/LngLatBounds) so the rest of index.html runs unchanged: all alert
 *     coloring, panel highlight, history repaint and shelter-time labels flow
 *     through setFeatureState exactly as on the WebGL map.
 *
 * Deliberate limitations versus the WebGL map (kept out to stay small):
 * heatmap/ellipse/prediction layers are accepted but not painted; layer-event
 * delegation only exists for 'alerts-hit' clicks; flyTo is an animated jump.
 *
 * The pure helpers are exposed as window.__redmapFallback.helpers so
 * tests/webgl-fallback.test.js can exercise them in node.
 */
(function () {
  'use strict';

  var LEAFLET_CSS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
  var LEAFLET_JS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
  var PROTOMAPS_LEAFLET_JS = 'https://unpkg.com/protomaps-leaflet@5.1.0/dist/protomaps-leaflet.js';

  // ---------- pure helpers (also unit-tested) ----------

  function webglAvailable() {
    try {
      var c = document.createElement('canvas');
      return !!(window.WebGLRenderingContext &&
        (c.getContext('webgl2') || c.getContext('webgl') || c.getContext('experimental-webgl')));
    } catch (e) {
      return false;
    }
  }

  function fallbackRequested(search) {
    try {
      return new URLSearchParams(search || '').get('renderer') === 'simple';
    } catch (e) {
      return false;
    }
  }

  // Light flavor = stock protomaps "light" overridden with the same WARM palette
  // the MapLibre style uses (WARM_FLAVOR in index.html). Dark = stock "dark",
  // matching the WebGL map, which uses basemaps.themes.black in dark mode.
  var WARM = {
    background: '#f5f0e8', earth: '#f5f0e8', park_a: '#d1e8c8', park_b: '#a8d890',
    hospital: '#f0e0e0', industrial: '#e0e8ec', school: '#f0e8d8', wood_a: '#c8d8b0',
    wood_b: '#8cc880', pedestrian: '#f0ebe0', scrub_a: '#d8e8d0', scrub_b: '#a0d090',
    sand: '#f0e8c0', beach: '#f0e8c0', aerodrome: '#e8e8f0', runway: '#f0f0f8',
    water: '#aad3df', buildings: '#e8dfd6', minor_service_casing: '#e4ddd4',
    minor_casing: '#e4ddd4', link_casing: '#e0c840', major_casing_early: '#e0c840',
    major_casing_late: '#e0c840', highway_casing_early: '#e0a820', highway_casing_late: '#e0a820',
    other: '#f5f0ea', minor_service: '#fafafa', minor_a: '#fafafa', minor_b: '#ffffff',
    link: '#fde090', major: '#fde090', highway: '#f8c840',
    city_label: '#333333', city_label_halo: '#ffffff', subplace_label: '#666666',
    subplace_label_halo: '#f5f0e8', state_label: '#888888', state_label_halo: '#f5f0e8',
    boundaries: '#555555', country_label: '#888888',
    landcover: {
      grassland: 'rgba(195,235,180,1)', barren: 'rgba(245,235,200,1)',
      urban_area: 'rgba(228,222,212,1)', farmland: 'rgba(215,235,200,1)',
      glacier: 'rgba(255,255,255,1)', scrub: 'rgba(220,235,200,1)',
      forest: 'rgba(185,225,190,1)'
    }
  };

  // Stock protomaps flavors (light / dark). protomaps-leaflet 5.1.0 does not export
  // them, so they are embedded here (values match the flavors the normal map uses).
  var BASE_LIGHT = {background:"#cccccc",earth:"#e2dfda",park_a:"#cfddd5",park_b:"#9cd3b4",hospital:"#e4dad9",industrial:"#d1dde1",school:"#e4ded7",wood_a:"#d0ded0",wood_b:"#a0d9a0",pedestrian:"#e3e0d4",scrub_a:"#cedcd7",scrub_b:"#99d2bb",glacier:"#e7e7e7",sand:"#e2e0d7",beach:"#e8e4d0",aerodrome:"#dadbdf",runway:"#e9e9ed",water:"#80deea",zoo:"#c6dcdc",military:"#dcdcdc",tunnel_other_casing:"#e0e0e0",tunnel_minor_casing:"#e0e0e0",tunnel_link_casing:"#e0e0e0",tunnel_major_casing:"#e0e0e0",tunnel_highway_casing:"#e0e0e0",tunnel_other:"#d5d5d5",tunnel_minor:"#d5d5d5",tunnel_link:"#d5d5d5",tunnel_major:"#d5d5d5",tunnel_highway:"#d5d5d5",pier:"#e0e0e0",buildings:"#cccccc",minor_service_casing:"#e0e0e0",minor_casing:"#e0e0e0",link_casing:"#e0e0e0",major_casing_late:"#e0e0e0",highway_casing_late:"#e0e0e0",other:"#ebebeb",minor_service:"#ebebeb",minor_a:"#ebebeb",minor_b:"#ffffff",link:"#ffffff",major_casing_early:"#e0e0e0",major:"#ffffff",highway_casing_early:"#e0e0e0",highway:"#ffffff",railway:"#a7b1b3",boundaries:"#adadad",bridges_other_casing:"#e0e0e0",bridges_minor_casing:"#e0e0e0",bridges_link_casing:"#e0e0e0",bridges_major_casing:"#e0e0e0",bridges_highway_casing:"#e0e0e0",bridges_other:"#ebebeb",bridges_minor:"#ffffff",bridges_link:"#ffffff",bridges_major:"#f5f5f5",bridges_highway:"#ffffff",roads_label_minor:"#91888b",roads_label_minor_halo:"#ffffff",roads_label_major:"#938a8d",roads_label_major_halo:"#ffffff",ocean_label:"#728dd4",subplace_label:"#8f8f8f",subplace_label_halo:"#e0e0e0",city_label:"#5c5c5c",city_label_halo:"#e0e0e0",state_label:"#b3b3b3",state_label_halo:"#e0e0e0",country_label:"#a3a3a3",address_label:"#91888b",address_label_halo:"#ffffff",pois:{blue:"#1A8CBD",green:"#20834D",lapis:"#315BCF",pink:"#EF56BA",red:"#F2567A",slategray:"#6A5B8F",tangerine:"#CB6704",turquoise:"#00C3D4"},landcover:{grassland:"rgba(210, 239, 207, 1)",barren:"rgba(255, 243, 215, 1)",urban_area:"rgba(230, 230, 230, 1)",farmland:"rgba(216, 239, 210, 1)",glacier:"rgba(255, 255, 255, 1)",scrub:"rgba(234, 239, 210, 1)",forest:"rgba(196, 231, 210, 1)"}};
  var BASE_DARK = {background:"#34373d",earth:"#1f1f1f",park_a:"#1c2421",park_b:"#192a24",hospital:"#252424",industrial:"#222222",school:"#262323",wood_a:"#202121",wood_b:"#202121",pedestrian:"#1e1e1e",scrub_a:"#222323",scrub_b:"#222323",glacier:"#1c1c1c",sand:"#212123",beach:"#28282a",aerodrome:"#1e1e1e",runway:"#333333",water:"#31353f",zoo:"#222323",military:"#242323",tunnel_other_casing:"#141414",tunnel_minor_casing:"#141414",tunnel_link_casing:"#141414",tunnel_major_casing:"#141414",tunnel_highway_casing:"#141414",tunnel_other:"#292929",tunnel_minor:"#292929",tunnel_link:"#292929",tunnel_major:"#292929",tunnel_highway:"#292929",pier:"#333333",buildings:"#111111",minor_service_casing:"#1f1f1f",minor_casing:"#1f1f1f",link_casing:"#1f1f1f",major_casing_late:"#1f1f1f",highway_casing_late:"#1f1f1f",other:"#333333",minor_service:"#333333",minor_a:"#3d3d3d",minor_b:"#333333",link:"#3d3d3d",major_casing_early:"#1f1f1f",major:"#3d3d3d",highway_casing_early:"#1f1f1f",highway:"#474747",railway:"#000000",boundaries:"#5b6374",bridges_other_casing:"#2b2b2b",bridges_minor_casing:"#1f1f1f",bridges_link_casing:"#1f1f1f",bridges_major_casing:"#1f1f1f",bridges_highway_casing:"#1f1f1f",bridges_other:"#333333",bridges_minor:"#333333",bridges_link:"#3d3d3d",bridges_major:"#3d3d3d",bridges_highway:"#474747",roads_label_minor:"#525252",roads_label_minor_halo:"#1f1f1f",roads_label_major:"#666666",roads_label_major_halo:"#1f1f1f",ocean_label:"#717784",subplace_label:"#525252",subplace_label_halo:"#1f1f1f",city_label:"#7a7a7a",city_label_halo:"#212121",state_label:"#3d3d3d",state_label_halo:"#1f1f1f",country_label:"#5c5c5c",address_label:"#525252",address_label_halo:"#1f1f1f",pois:{blue:"#4299BB",green:"#30C573",lapis:"#2B5CEA",pink:"#EF56BA",red:"#F2567A",slategray:"#93939F",tangerine:"#F19B6E",turquoise:"#00C3D4"},landcover:{grassland:"rgba(30, 41, 31, 1)",barren:"rgba(38, 38, 36, 1)",urban_area:"rgba(28, 28, 28, 1)",farmland:"rgba(31, 36, 32, 1)",glacier:"rgba(43, 43, 43, 1)",scrub:"rgba(34, 36, 30, 1)",forest:"rgba(28, 41, 37, 1)"}};

  function buildFlavor(baseLight, baseDark, isDark) {
    if (isDark) return baseDark;
    var out = {};
    for (var k in baseLight) out[k] = baseLight[k];
    for (var k2 in WARM) out[k2] = WARM[k2];
    return out;
  }

  // Place-label rules, matching the WebGL look:
  //  - locality labels are CENTERED on the town point at every zoom (stock
  //    protomaps-leaflet draws z<=8 localities as a dot with a right-offset
  //    label; replaced with a CenteredTextSymbolizer).
  //  - The library's own z>=9 locality rule ships without stroke/width
  //    attributes; its draw then throws mid-pass and silently kills ALL labels
  //    (and the tile-done callback). Patched with halo stroke/width.
  function patchLabelRules(protomapsL, labelRules, flavor, lang, zoneRing) {
    lang = lang || 'he';
    function attr(v) { return { get: function () { return v; } }; }
    var g = null, l9 = null, i;
    for (i = 0; i < labelRules.length; i++) {
      var r = labelRules[i];
      if (r.dataLayer !== 'places') continue;
      if (r.maxzoom === 8) g = r;
      if (r.minzoom === 9) l9 = r;
    }
    if (l9 && l9.symbolizer && l9.symbolizer.centered && l9.symbolizer.centered.symbolizer) {
      var inn = l9.symbolizer.centered.symbolizer;
      if (inn.stroke === undefined) inn.stroke = attr(flavor.city_label_halo);
      if (inn.width === undefined) inn.width = attr(1);
    }
    if (g) {
      g.symbolizer = new protomapsL.CenteredTextSymbolizer({
        labelProps: ['name:' + lang, 'name'],
        fill: flavor.city_label,
        stroke: flavor.city_label_halo,
        width: 1,
        lineHeight: 1.2,
        font: '400 12px sans-serif'
      });
    }
    // Settlement labels only inside the alert-zone area, like the WebGL style's
    // 'within' filter. At place() time the point is in world pixels at the label
    // zoom (tile origin + scaled tile coords, 256 px tiles), so it converts
    // straight back to lon/lat for the point-in-outline test.
    if (zoneRing && zoneRing.length > 2) {
      for (i = 0; i < labelRules.length; i++) {
        var pr = labelRules[i];
        if (pr.dataLayer !== 'places' || !pr.symbolizer || typeof pr.symbolizer.place !== 'function') continue;
        (function (sym) {
          var orig = sym.place;
          sym.place = function (layout, geom, feature) {
            var pt = geom && geom[0] && geom[0][0];
            if (pt && layout && typeof layout.zoom === 'number') {
              var kind = feature && feature.props && feature.props.kind;
              if (kind === 'locality' || kind === 'neighbourhood' || kind === 'macrohood') {
                var n = 256 * Math.pow(2, layout.zoom);
                var lng = pt.x / n * 360 - 180;
                var lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * pt.y / n))) * 180 / Math.PI;
                if (!pointInRing(lng, lat, zoneRing)) return undefined;
              }
            }
            return orig.apply(this, arguments);
          };
        })(pr.symbolizer);
      }
    }
    return labelRules;
  }

  // Foreign borders: keep only the dashed grey neighbour-country lines, exactly
  // the filter the WebGL style uses; Israel's own border and disputed outlines
  // come from locations_polygons.json `_border`, never from OSM boundaries.
  function patchBoundaryRules(protomapsL, paintRules, isDark) {
    var found = [];
    for (var i = 0; i < paintRules.length; i++) {
      if (paintRules[i].dataLayer === 'boundaries') found.push(paintRules[i]);
    }
    if (!found.length) return paintRules;
    var b0 = found[0];
    b0.filter = function (z, f) {
      var p = (f && f.props) || {};
      var disp = p.disputed === true || p.disputed === 'true' || p.disputed === 'yes';
      return (p.kind_detail !== undefined ? p.kind_detail <= 2 : true) &&
        !disp && p.adm0_l !== 'ISR' && p.adm0_r !== 'ISR';
    };
    // A fresh symbolizer: the constructor wraps dash in its interpolator class,
    // which field-patching a plain array onto the old symbolizer never does.
    b0.symbolizer = new protomapsL.LineSymbolizer({
      color: isDark ? '#b8b8b8' : '#8a8a8a',
      width: 1.3,
      opacity: 0.75,
      dash: [4, 3]
    });
    for (var j = 1; j < found.length; j++) found[j].filter = function () { return false; };
    return paintRules;
  }

  // Zone-mesh line style. Same colors as the WebGL alerts-borders layer
  // (#9ca3af light / #8f9aa8 dark) and the same zoom interpolation, scaled up
  // because a thin SVG stroke reads weaker than a GL line at equal width x
  // opacity (tuned against side-by-side screenshots, approved by the site owner).
  function piecewise(z, p1, p2, p3) {
    var zs = [p1[0], p2[0], p3[0]], vs = [p1[1], p2[1], p3[1]];
    if (z <= zs[0]) return vs[0];
    if (z >= zs[2]) return vs[2];
    var i = z < zs[1] ? 0 : 1;
    return vs[i] + (z - zs[i]) * (vs[i + 1] - vs[i]) / (zs[i + 1] - zs[i]);
  }

  function meshPaint(isDark, z) {
    return {
      color: isDark ? '#8f9aa8' : '#9ca3af',
      weight: isDark ? piecewise(z, [6, 0.4], [8, 0.7], [11, 1.0])
                     : piecewise(z, [6, 0.75], [8, 1.3], [11, 1.9]),
      opacity: isDark ? piecewise(z, [6, 0.16], [8, 0.28], [11, 0.42])
                      : piecewise(z, [6, 0.28], [8, 0.47], [11, 0.68]),
      fill: false, fillOpacity: 0, fillColor: 'transparent'
    };
  }

  function veilPaint(isDark) {
    return {
      stroke: false,
      fillColor: isDark ? '#0c0e13' : '#9aa1a8',
      fillOpacity: isDark ? 0.34 : 0.16,
      interactive: false
    };
  }

  function borderPaints(isDark) {
    return {
      casing: { color: isDark ? '#000000' : '#ffffff', opacity: 0.45, weight: 4.4 },
      core: { color: isDark ? '#b3b3b3' : '#565656', opacity: 0.95, weight: 2.2 }
    };
  }

  var SCHEMATIC_MAX_ZOOM = 8;

  var ATTRIBUTION = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';

  var PMTILES_ORIGINAL_URL = 'https://assets.redmap.dev/middle-east.pmtiles';

  var BANNER_TEXT = 'הדפדפן לא הצליח להפעיל \u2066WebGL\u2069 — מוצגת מפה חלופית פשוטה. כל ההתרעות ממשיכות להתעדכן.';
  var BANNER_TEXT_FORCED = 'מצב מפה פשוטה \u2066(?renderer=simple)\u2069 — ללא \u2066WebGL\u2069.';

  // Point-in-polygon (ray cast) for a [lng,lat] ring.
  function pointInRing(lng, lat, ring) {
    var inside = false;
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      var xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if (((yi > lat) !== (yj > lat)) &&
          (lng < (xj - xi) * (lat - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }

  function ringCentroid(ring) {
    var pts = ring;
    var n0 = pts.length;
    // GeoJSON rings repeat the first point at the end; don't count it twice.
    if (n0 > 1 && pts[0][0] === pts[n0 - 1][0] && pts[0][1] === pts[n0 - 1][1]) n0--;
    var sx = 0, sy = 0;
    for (var i = 0; i < n0; i++) { sx += pts[i][0]; sy += pts[i][1]; }
    return [sx / n0, sy / n0]; // [lng, lat]
  }

  // Full polygon test: inside the exterior ring and outside every hole.
  function insidePolygon(lng, lat, coords) {
    if (!pointInRing(lng, lat, coords[0])) return false;
    for (var h = 1; h < coords.length; h++) {
      if (pointInRing(lng, lat, coords[h])) return false;
    }
    return true;
  }

  // A vertex-average centroid falls outside a concave zone, landing its label
  // in a neighbouring area. Keep the centroid when it is inside; otherwise scan
  // the bounding box for an interior point, preferring the one farthest from
  // the ring's vertices (a cheap pole-of-inaccessibility approximation).
  function interiorPoint(coords) {
    var ring = coords[0];
    var c = ringCentroid(ring);
    if (insidePolygon(c[0], c[1], coords)) return c;
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (var i = 0; i < ring.length; i++) {
      if (ring[i][0] < minX) minX = ring[i][0];
      if (ring[i][0] > maxX) maxX = ring[i][0];
      if (ring[i][1] < minY) minY = ring[i][1];
      if (ring[i][1] > maxY) maxY = ring[i][1];
    }
    var best = null, bestScore = -1;
    for (var pass = 0; pass < 2 && !best; pass++) {
      var steps = pass === 0 ? 24 : 96;
      for (var gx = 0; gx <= steps; gx++) {
        for (var gy = 0; gy <= steps; gy++) {
          var x = minX + (maxX - minX) * gx / steps;
          var y = minY + (maxY - minY) * gy / steps;
          if (!insidePolygon(x, y, coords)) continue;
          var score = Infinity;
          for (var v = 0; v < ring.length; v++) {
            var dx = ring[v][0] - x, dy = ring[v][1] - y;
            var d2 = dx * dx + dy * dy;
            if (d2 < score) score = d2;
          }
          if (score > bestScore) { bestScore = score; best = [x, y]; }
        }
      }
    }
    return best || c;
  }

  // ----- small style-spec evaluation (the subset the page's overlays use) ----

  function numOr(v, dflt) { return (typeof v === 'number' && isFinite(v)) ? v : dflt; }

  function evalExpr(expr, props) {
    if (!Array.isArray(expr)) return expr;
    var op = expr[0];
    // A bare array (e.g. line-dasharray [10, 8]) is a literal value, not an expression.
    if (typeof op !== 'string') return expr;
    if (op === 'get') return props ? props[expr[1]] : undefined;
    if (op === 'coalesce') {
      for (var i = 1; i < expr.length; i++) {
        var v = evalExpr(expr[i], props);
        if (v !== null && v !== undefined) return v;
      }
      return null;
    }
    if (op === 'literal') return expr[1];
    return undefined;
  }

  function filterMatch(filter, props) {
    if (!Array.isArray(filter)) return true;
    var op = filter[0];
    if (op === '==') return evalExpr(filter[1], props) === evalExpr(filter[2], props);
    if (op === '!=') return evalExpr(filter[1], props) !== evalExpr(filter[2], props);
    if (op === 'all') {
      for (var i = 1; i < filter.length; i++) if (!filterMatch(filter[i], props)) return false;
      return true;
    }
    if (op === 'any') {
      for (var j = 1; j < filter.length; j++) if (filterMatch(filter[j], props)) return true;
      return false;
    }
    return true;
  }

  // MapLibre fill/line paint -> Leaflet path style, resolved per feature so
  // data-driven values (e.g. ['coalesce', ['get', 'fillColor'], dflt]) work.
  function overlayStyle(def) {
    var paint = def.paint || {};
    return function (f) {
      var p = (f && f.properties) || {};
      if (def.type === 'fill') {
        return {
          stroke: false,
          fillColor: evalExpr(paint['fill-color'], p) || '#951111',
          fillOpacity: numOr(evalExpr(paint['fill-opacity'], p), 0.1)
        };
      }
      var st = {
        color: evalExpr(paint['line-color'], p) || '#1d4ed8',
        weight: numOr(evalExpr(paint['line-width'], p), 2),
        opacity: numOr(evalExpr(paint['line-opacity'], p), 0.9),
        fill: false, fillOpacity: 0
      };
      var da = evalExpr(paint['line-dasharray'], p);
      if (Array.isArray(da)) st.dashArray = da.join(' ');
      return st;
    };
  }

  function isOverlayLayerDef(def, sources) {
    if (!def || (def.type !== 'fill' && def.type !== 'line' && def.type !== 'circle')) return false;
    if (!def.source || def.source === 'alerts-source') return false;
    var src = sources && sources[def.source];
    return !!(src && src.type === 'geojson');
  }

  // Slim-archive recovery, equivalent to the page's FallbackSource: the first
  // failed (non-aborted) range request permanently switches reads to the
  // original archive. Tile offsets handed out so far index the slim archive, so
  // the caller rebuilds the layer via onSwap and the new archive re-reads its
  // own header before serving tiles. Returns the plain URL when the pmtiles
  // library is unavailable (its FetchSource supplies the exact request rules).
  function makeRecoveringSource(pmtilesLib, httpUrl, originalUrl, onSwap) {
    if (!pmtilesLib || !pmtilesLib.FetchSource || !pmtilesLib.PMTiles) return httpUrl;
    var slim = new pmtilesLib.FetchSource(httpUrl);
    var original = new pmtilesLib.FetchSource(originalUrl);
    var useOriginal = false;
    // protomaps-leaflet calls getZxy on a PMTiles instance, so wrap the
    // recovering source in one rather than passing the raw source object.
    return new pmtilesLib.PMTiles({
      getKey: function () { return httpUrl; },
      getBytes: function (offset, length, signal, etag) {
        var active = useOriginal ? original : slim;
        return active.getBytes(offset, length, signal, etag).then(function (v) {
          return v;
        }, function (e) {
          if ((signal && signal.aborted) || (e && e.name === 'AbortError')) throw e;
          if (useOriginal) throw e;
          useOriginal = true;
          console.error('fallback: slim PMTiles archive failed, switching to the original archive', e);
          if (onSwap) setTimeout(onSwap, 0);
          throw e;
        });
      }
    });
  }

  // ---------- library bootstrap (runs synchronously during page parse) ------

  var forced = fallbackRequested(typeof location !== 'undefined' ? location.search : '');
  var needed = forced || !webglAvailable();
  if (needed && typeof document !== 'undefined') {
    document.write('<link rel="stylesheet" href="' + LEAFLET_CSS + '">');
    document.write('<script src="' + LEAFLET_JS + '"><\/script>');
    document.write('<script src="' + PROTOMAPS_LEAFLET_JS + '"><\/script>');
  }

  function installBanner(text) {
    var bar = document.createElement('div');
    bar.textContent = text;
    bar.className = 'fb-banner';
    document.body.appendChild(bar);
  }

  function installStyles(isDark) {
    var st = document.createElement('style');
    st.textContent =
      // Leaflet only reveals a tile once its load callback fires; a label-pass
      // hiccup must never leave a painted tile hidden.
      '.leaflet-tile{visibility:inherit !important}' +
      '@keyframes fbpulse{0%{fill-opacity:.5}50%{fill-opacity:.25}100%{fill-opacity:.5}}' +
      '.fb-banner{position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:100001;' +
      'background:#b45309;color:#fff;border-radius:8px;padding:6px 14px;font-size:13px;font-weight:600;' +
      'box-shadow:0 1px 6px rgba(0,0,0,.3);direction:rtl;font-family:Arial;unicode-bidi:isolate;' +
      'max-width:calc(100vw - 20px);box-sizing:border-box;text-align:center}' +
      // Phones: the status card owns the top strip; sit just below it, right of the zoom/menu column.
      '@media (max-width:600px){.fb-banner{left:calc(50% + 24px);width:max-content;max-width:calc(100vw - 110px);top:64px;' +
      'font-size:11px;padding:3px 10px;opacity:.92;pointer-events:none}' +
      '.leaflet-bottom.leaflet-right{right:auto;left:0}}' +
      '.fb-alert-label{background:#b91c1c;color:#fff;border:1.5px solid #7f1d1d;font-weight:700;' +
      'border-radius:6px;font-size:13px;padding:1px 6px;box-shadow:0 1px 4px rgba(0,0,0,.35);' +
      'white-space:nowrap;pointer-events:none}' +
      '.leaflet-control-attribution{background:' + (isDark ? 'rgba(20,20,20,.55)' : 'rgba(255,255,255,.55)') + '!important;' +
      'color:#9ca3af!important;font-size:10px!important;padding:1px 6px!important;direction:ltr}' +
      '.leaflet-control-attribution a{color:#9ca3af!important;text-decoration:none}';
    document.head.appendChild(st);
  }

  // ---------- the shim ----------

  function isDarkNow() {
    return document.body.classList.contains('dark');
  }

  // When the fallback is entered late (WebGL probe passed but MapLibre's constructor
  // threw) the libraries were not requested at parse time. Load them synchronously.
  function loadScriptSync(url) {
    var xhr = new XMLHttpRequest();
    xhr.open('GET', url, false);
    xhr.send(null);
    if (xhr.status !== 200) throw new Error('webgl-fallback: could not load ' + url);
    (0, eval)(xhr.responseText + '\n//# sourceURL=' + url);
  }

  function ensureLibs() {
    if (!window.L) {
      var link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = LEAFLET_CSS;
      document.head.appendChild(link);
      loadScriptSync(LEAFLET_JS);
    }
    if (!window.protomapsL) loadScriptSync(PROTOMAPS_LEAFLET_JS);
  }

  function createMap(options) {
    ensureLibs();
    var L = window.L, P = window.protomapsL;
    if (!L || !P) throw new Error('webgl-fallback: leaflet/protomaps-leaflet not loaded');

    installStyles(isDarkNow());
    installBanner(forced ? BANNER_TEXT_FORCED : BANNER_TEXT);

    var container = typeof options.container === 'string'
      ? document.getElementById(options.container) : options.container;

    var listeners = {};        // type -> [ {layer, fn} ]
    var featureState = {};     // sourceId -> id -> state
    var sources = {};          // id -> {type, data, setData()}
    var layers = {};           // id -> {def, paint:{}, layout:{}}
    var layerOrder = [];
    var moveToken = 0; // latest flyTo/jumpTo; stale flyTo timers must not fire moveend
    var alertLabelMarkers = {}; // zone name -> L.Marker
    var suppressedLabel = null; // zone whose name is already shown by the selection popup

    var map = L.map(container, {
      center: options.center ? [options.center[1], options.center[0]] : [31.4, 35.0],
      zoom: options.zoom || 7,
      minZoom: options.minZoom || 6.8,
      zoomControl: false,
      attributionControl: false,
      fadeAnimation: false,
      zoomAnimation: true
    });
    var zoomCtl = L.control.zoom({ position: 'topleft' }).addTo(map);
    // Reuse the page's own MapLibre control classes: its CSS and JS dock the zoom
    // bar under the status card and the menu button beneath it.
    (function () {
      var bar = zoomCtl.getContainer();
      var corner = bar && bar.parentNode;
      if (corner) corner.classList.add('maplibregl-ctrl-top-left');
      if (bar) bar.classList.add('maplibregl-ctrl-group');
      var a = bar && bar.querySelectorAll('a');
      if (a && a.length > 1) {
        a[0].classList.add('maplibregl-ctrl-zoom-in');
        a[1].classList.add('maplibregl-ctrl-zoom-out');
      }
    })();
    L.control.attribution({ position: 'bottomright', prefix: false })
      .addAttribution(ATTRIBUTION).addTo(map);

    var basemapLayer = null;
    var meshLayer = null, veilLayer = null, borderCasing = null, borderCore = null;
    var alertsFill = null, alertsGlow = null, alertsStroke = null;
    var borderLL = null;

    function fire(type, e) {
      var list = listeners[type] || [];
      e = e || {};
      e.type = type;
      e.point = e.point || (e.lngLat ? map.latLngToContainerPoint([e.lngLat.lat, e.lngLat.lng]) : undefined);
      for (var i = 0; i < list.length; i++) {
        if (list[i].layer) {
          var feats = featuresAt(e.lngLat, sourceForLayer(list[i].layer));
          if (!feats.length) continue;
          e.features = feats;
        }
        try { list[i].fn(e); } catch (err) { console.error('fallback listener', type, err); }
      }
    }

    // The source a layer-scoped listener hit-tests against (ellipse overlays
    // etc.), defaulting to the alert zones.
    function sourceForLayer(layerId) {
      var l = layers[layerId];
      return (l && l.def && l.def.source) || 'alerts-source';
    }

    function featuresAt(lngLat, sourceId) {
      var out = [];
      var src = sources[sourceId || 'alerts-source'];
      if (!src || !src.data || !lngLat) return out;
      var feats = src.data.features || [];
      for (var i = 0; i < feats.length; i++) {
        var geom = feats[i].geometry;
        if (!geom) continue;
        var polys = geom.type === 'Polygon' ? [geom.coordinates]
          : geom.type === 'MultiPolygon' ? geom.coordinates : [];
        for (var p = 0; p < polys.length; p++) {
          if (insidePolygon(lngLat.lng, lngLat.lat, polys[p])) {
            out.push({ id: feats[i].id, properties: feats[i].properties, geometry: geom });
            break;
          }
        }
      }
      return out;
    }

    // ----- basemap -----
    function currentFlavor() {
      return buildFlavor(BASE_LIGHT, BASE_DARK, isDarkNow());
    }

    function buildBasemap() {
      var isDark = isDarkNow();
      var flavor = buildFlavor(BASE_LIGHT, BASE_DARK, isDark);
      var paintRules = patchBoundaryRules(P, P.paintRules(flavor), isDark);
      var pageLang = (typeof window.currentLang === 'string' && window.currentLang) || 'he';
      var labelRules = patchLabelRules(P, P.labelRules(flavor, pageLang), flavor, pageLang, window.REDMAP_ZONE_RING);
      var url = pmtilesUrl(options.style);
      if (basemapLayer) { map.removeLayer(basemapLayer); basemapLayer = null; }
      basemapLayer = P.leafletLayer({
        // Recovering source: if the slim archive fails, reads switch to the
        // original archive and the layer is rebuilt against its own header.
        url: makeRecoveringSource(window.pmtiles, url, PMTILES_ORIGINAL_URL, function () {
          buildBasemap();
        }),
        paintRules: paintRules,
        labelRules: labelRules,
        backgroundColor: flavor.background,
        attribution: ATTRIBUTION
      });
      basemapLayer.addTo(map);
      if (basemapLayer.bringToBack) basemapLayer.bringToBack();
      schematicBg = flavor.earth || flavor.background;
      applySchematic();
      // Cross-tile labels land after neighbours render; one extra pass settles them.
      setTimeout(function () {
        try { basemapLayer && basemapLayer.rerenderTiles(); } catch (e) {}
      }, 2500);
    }

    // At zoom <= SCHEMATIC_MAX_ZOOM the normal map shows only the border and zone
    // mesh on a flat background (no roads, water or labels). Match that.
    var schematicBg;
    function applySchematic() {
      var flat = map.getZoom() <= SCHEMATIC_MAX_ZOOM;
      var c = map.getContainer();
      if (c && schematicBg) c.style.background = schematicBg;
      if (basemapLayer && basemapLayer.getContainer) {
        var bc = basemapLayer.getContainer();
        if (bc) bc.style.display = flat ? 'none' : '';
      }
      if (veilLayer) {
        if (flat) { if (map.hasLayer(veilLayer)) map.removeLayer(veilLayer); }
        else if (!map.hasLayer(veilLayer)) { veilLayer.addTo(map); if (veilLayer.bringToBack) veilLayer.bringToBack(); }
      }
    }

    function pmtilesUrl(style) {
      try {
        var u = style && style.sources && style.sources.protomaps && style.sources.protomaps.url;
        if (u && u.indexOf('pmtiles://') === 0) return u.slice('pmtiles://'.length);
        if (u) return u;
      } catch (e) {}
      return 'https://assets.redmap.dev/middle-east.slim-20261102.pmtiles';
    }

    // ----- static overlays (border, veil, mesh) -----
    var POLYGONS_URL = 'locations_polygons.json';
    var zonesReady = false;
    var pendingFeatures = null; // alerts-source data waiting for zones fetch

    fetch(POLYGONS_URL).then(function (r) { return r.json(); }).then(function (d) {
      borderLL = (d._border || []).map(function (p) { return [p[1], p[0]]; });
      var world = [[90, -180], [90, 180], [-90, 180], [-90, -180]];
      if (borderLL.length > 2) {
        veilLayer = L.polygon([world, borderLL], veilPaint(isDarkNow())).addTo(map);
        applySchematic();
        var bp = borderPaints(isDarkNow());
        borderCasing = L.polyline(borderLL, {
          color: bp.casing.color, opacity: bp.casing.opacity, weight: bp.casing.weight,
          interactive: false, lineJoin: 'round'
        }).addTo(map);
        borderCore = L.polyline(borderLL, {
          color: bp.core.color, opacity: bp.core.opacity, weight: bp.core.weight,
          interactive: false, lineJoin: 'round'
        }).addTo(map);
      }

      // Same name filter, polygon nesting and feature ids as the page's buildPolygons().
      var feats = [];
      Object.keys(d).forEach(function (name) {
        var safe = name.toLowerCase();
        if (safe.indexOf('border') !== -1 || safe.indexOf('israel') !== -1 || safe.indexOf('ישראל') !== -1) return;
        var coords = d[name];
        if (!Array.isArray(coords) || !coords.length || !Array.isArray(coords[0])) return;
        var nested = Array.isArray(coords[0][0]);
        feats.push({
          type: 'Feature', id: feats.length,
          properties: { name: name },
          geometry: { type: 'Polygon', coordinates: nested ? coords : [coords] }
        });
      });
      meshLayer = L.geoJSON(
        { type: 'FeatureCollection', features: feats },
        { style: function () { return meshPaint(isDarkNow(), map.getZoom()); }, interactive: false }
      ).addTo(map);
      zonesReady = true;
      if (pendingFeatures) { buildAlertLayers(pendingFeatures); pendingFeatures = null; }
      restyleAlerts();
    }).catch(function (e) {
      console.error('fallback: polygons fetch failed', e);
      // No mesh/border, but alerts must still draw.
      zonesReady = true;
      if (pendingFeatures) { buildAlertLayers(pendingFeatures); pendingFeatures = null; }
    });

    map.on('zoomend', function () {
      applySchematic();
      if (meshLayer) meshLayer.setStyle(meshPaint(isDarkNow(), map.getZoom()));
    });

    // ----- alert rendering from feature-state -----
    function stateFor(id) {
      var s = featureState['alerts-source'];
      return (s && s[id]) || {};
    }

    var alertPaths = {}; // feature id -> {fill, stroke, glow} Leaflet paths

    function buildAlertLayers(geojson) {
      if (alertsFill) { map.removeLayer(alertsFill); alertsFill = null; }
      if (alertsStroke) { map.removeLayer(alertsStroke); alertsStroke = null; }
      if (alertsGlow) { map.removeLayer(alertsGlow); alertsGlow = null; }
      alertPaths = {};
      alertsFill = L.geoJSON(geojson, {
        interactive: false,
        style: function (f) {
          var st = stateFor(f.id);
          return {
            stroke: false,
            fillColor: st.fillColor || '#888888',
            fillOpacity: (st.fillOpacity !== undefined ? st.fillOpacity : 0.01)
          };
        }
      }).addTo(map);
      alertsStroke = L.geoJSON(geojson, {
        interactive: false,
        style: function (f) {
          var st = stateFor(f.id);
          return {
            color: st.lineColor || '#aaaaaa',
            weight: 1.5,
            opacity: st.lineOpacity || 0,
            fill: false, fillOpacity: 0
          };
        }
      }).addTo(map);
      alertsGlow = L.geoJSON(geojson, {
        interactive: false,
        style: function (f) {
          var st = stateFor(f.id);
          return {
            color: st.lineColor || 'transparent',
            weight: glowWidth,
            opacity: (st.lineOpacity || 0) * 0.6,
            fill: false, fillOpacity: 0, lineJoin: 'round'
          };
        }
      }).addTo(map);
      [[alertsFill, 'fill'], [alertsStroke, 'stroke'], [alertsGlow, 'glow']].forEach(function (pair) {
        pair[0].eachLayer(function (l) {
          if (l.feature && l.feature.id !== undefined) {
            (alertPaths[l.feature.id] = alertPaths[l.feature.id] || {})[pair[1]] = l;
          }
        });
      });
      applyAlertVisibility();
    }

    // The activation rule shared by restyling and label placement.
    function alertActive(st) {
      // #888888 is the page's neutral selection highlight, never an alert colour.
      return !!(st && st.fillColor && String(st.fillColor).toLowerCase() !== '#888888' &&
        (st.fillOpacity || 0) > 0.1);
    }

    // Restyle only the paths of the feature whose state changed; a full
    // restyleAlerts() redraws every zone on each alert update.
    function restyleAlertFeature(id) {
      var rec = alertPaths[id];
      if (!rec) { restyleAlerts(); return; }
      if (rec.fill) rec.fill.setStyle(alertsFill.options.style(rec.fill.feature));
      if (rec.stroke) rec.stroke.setStyle(alertsStroke.options.style(rec.stroke.feature));
      if (rec.glow) rec.glow.setStyle(alertsGlow.options.style(rec.glow.feature));
    }

    // Honour visibility set by the page (e.g. hiding alerts while the heatmap shows).
    function applyAlertVisibility() {
      [['alerts-fill', alertsFill], ['alerts-stroke', alertsStroke], ['alerts-glow', alertsGlow]].forEach(function (p) {
        var layer = p[1];
        if (!layer) return;
        var hidden = layers[p[0]] && layers[p[0]].layout && layers[p[0]].layout.visibility === 'none';
        if (hidden && map.hasLayer(layer)) map.removeLayer(layer);
        else if (!hidden && !map.hasLayer(layer)) layer.addTo(map);
      });
    }

    // ----- generic GeoJSON overlays (ellipse mode, prediction mode, ...) -----
    var overlayLayers = {}; // layer id -> {def, sourceId, layer}

    function renderOverlayLayer(def) {
      var src = sources[def.source];
      var data = (src && src.data) || { type: 'FeatureCollection', features: [] };
      var layer = L.geoJSON(data, {
        interactive: false,
        filter: function (f) { return filterMatch(def.filter, (f && f.properties) || {}); },
        style: def.type === 'circle' ? undefined : overlayStyle(def),
        pointToLayer: def.type === 'circle' ? function (f, ll) {
          var p = (f && f.properties) || {};
          var paint = def.paint || {};
          return L.circleMarker(ll, {
            interactive: false,
            radius: numOr(evalExpr(paint['circle-radius'], p), 6),
            color: evalExpr(paint['circle-stroke-color'], p) || 'transparent',
            weight: numOr(evalExpr(paint['circle-stroke-width'], p), 0),
            opacity: 1,
            fillColor: evalExpr(paint['circle-color'], p) || '#ffffff',
            fillOpacity: numOr(evalExpr(paint['circle-opacity'], p), 1)
          });
        } : undefined
      });
      overlayLayers[def.id] = { def: def, sourceId: def.source, layer: layer };
      layer.addTo(map);
      applyOverlayVisibility(def.id);
    }

    function applyOverlayVisibility(id) {
      var rec = overlayLayers[id];
      if (!rec) return;
      var hidden = layers[id] && layers[id].layout && layers[id].layout.visibility === 'none';
      if (hidden && map.hasLayer(rec.layer)) map.removeLayer(rec.layer);
      else if (!hidden && !map.hasLayer(rec.layer)) rec.layer.addTo(map);
    }

    // A source's data changed: reload every overlay layer drawn from it.
    function refreshOverlaysForSource(sourceId) {
      Object.keys(overlayLayers).forEach(function (lid) {
        var rec = overlayLayers[lid];
        if (rec.sourceId !== sourceId) return;
        rec.layer.clearLayers();
        var src = sources[sourceId];
        if (src && src.data) rec.layer.addData(src.data);
        applyOverlayVisibility(lid);
      });
    }

    function refreshOverlayStyle(id) {
      var rec = overlayLayers[id];
      if (!rec) return;
      if (rec.def.type === 'circle') {
        // pointToLayer reads def.paint at creation time; rebuild the points.
        refreshOverlaysForSource(rec.sourceId);
      } else {
        rec.layer.setStyle(overlayStyle(rec.def));
      }
    }

    var glowWidth = 3; // mirrors the alerts-glow pulse driven via setPaintProperty

    function restyleAlerts() {
      if (alertsFill) alertsFill.setStyle(alertsFill.options.style);
      if (alertsStroke) alertsStroke.setStyle(alertsStroke.options.style);
      if (alertsGlow) alertsGlow.setStyle(alertsGlow.options.style);
      rebuildAlertLabels();
    }

    // Red zone-name labels, centered in the polygon, for zones under an active
    // alert; overlapping neighbours give way (smaller zones keep their label).
    function rebuildAlertLabels() {
      Object.keys(alertLabelMarkers).forEach(function (k) {
        map.removeLayer(alertLabelMarkers[k]);
        delete alertLabelMarkers[k];
      });
      var src = sources['alerts-source'];
      if (!src || !src.data) return;
      var feats = src.data.features || [];
      var active = [];
      for (var i = 0; i < feats.length; i++) {
        var st = stateFor(feats[i].id);
        if (alertActive(st) && feats[i].properties.name !== suppressedLabel) {
          // Interior point: a plain centroid can land outside a concave zone.
          var c = interiorPoint(feats[i].geometry.coordinates);
          active.push({ name: feats[i].properties.name, center: c });
        }
      }
      active.sort(function (a, b) { return a.center[1] - b.center[1]; });
      var placed = [];
      active.forEach(function (z) {
        var pt = map.latLngToContainerPoint([z.center[1], z.center[0]]);
        for (var i = 0; i < placed.length; i++) {
          var dx = pt.x - placed[i].x, dy = pt.y - placed[i].y;
          if (dx * dx + dy * dy < 28 * 28) return; // too close to a placed label
        }
        placed.push(pt);
        var m = L.marker([z.center[1], z.center[0]], {
          interactive: false,
          icon: L.divIcon({ className: 'fb-alert-label', html: escapeHtml(z.name), iconSize: null })
        }).addTo(map);
        alertLabelMarkers[z.name] = m;
      });
    }

    function escapeHtml(s) {
      return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    map.on('moveend', function () { rebuildAlertLabels(); fire('moveend'); });
    map.on('move', function () { fire('move'); });
    map.on('movestart', function () { fire('movestart'); });
    map.on('zoomstart', function () { fire('zoomstart'); });
    map.on('click', function (e) {
      fire('click', { lngLat: { lng: e.latlng.lng, lat: e.latlng.lat } });
    });
    map.on('dblclick', function (e) {
      fire('dblclick', { lngLat: { lng: e.latlng.lng, lat: e.latlng.lat } });
    });

    buildBasemap();

    // ----- maplibregl.Map-compatible surface -----
    var shim = {
      on: function (type, layer, fn) {
        if (typeof layer === 'function') { fn = layer; layer = null; }
        if (type === 'load') {
          setTimeout(function () { fn({ type: 'load' }); }, 0);
          return shim;
        }
        if (type === 'idle') {
          setTimeout(function () { fn({ type: 'idle' }); }, 1200);
          return shim;
        }
        (listeners[type] = listeners[type] || []).push({ layer: layer, fn: fn });
        return shim;
      },
      once: function (type, fn) {
        if (type === 'load') { setTimeout(function () { fn({ type: 'load' }); }, 0); return shim; }
        if (type === 'idle') { setTimeout(function () { fn({ type: 'idle' }); }, 1200); return shim; }
        var wrapped = function (e) { shim.off(type, wrapped); fn(e); };
        return shim.on(type, wrapped);
      },
      off: function (type, fn) {
        var list = listeners[type] || [];
        for (var i = list.length - 1; i >= 0; i--) {
          if (list[i].fn === fn) list.splice(i, 1);
        }
        return shim;
      },
      fire: fire,

      addSource: function (id, def) {
        sources[id] = {
          type: def && def.type,
          data: def && def.data,
          setData: function (d) {
            this.data = d;
            if (id === 'alerts-source') {
              if (zonesReady) buildAlertLayers(d); else pendingFeatures = d;
              restyleAlerts();
            }
            refreshOverlaysForSource(id);
            fire('sourcedata', { sourceId: id, isSourceLoaded: true });
          }
        };
        if (id === 'alerts-source' && sources[id].data) {
          if (zonesReady) buildAlertLayers(sources[id].data); else pendingFeatures = sources[id].data;
        }
        // Layers added before their source existed render now.
        layerOrder.forEach(function (lid) {
          var l = layers[lid];
          if (l && l.def.source === id && isOverlayLayerDef(l.def, sources) && !overlayLayers[lid]) {
            renderOverlayLayer(l.def);
          }
        });
        return shim;
      },
      getSource: function (id) { return sources[id]; },

      addLayer: function (def) {
        def.paint = def.paint || {};
        def.layout = def.layout || {};
        layers[def.id] = { def: def, paint: def.paint, layout: def.layout };
        layerOrder.push(def.id);
        // Generic geojson overlays (ellipse/prediction geometry) paint too.
        if (isOverlayLayerDef(def, sources)) renderOverlayLayer(def);
        return shim;
      },
      getLayer: function (id) { return layers[id] ? layers[id].def : undefined; },
      removeLayer: function (id) {
        delete layers[id];
        var i = layerOrder.indexOf(id);
        if (i !== -1) layerOrder.splice(i, 1);
        var rec = overlayLayers[id];
        if (rec) {
          if (map.hasLayer(rec.layer)) map.removeLayer(rec.layer);
          delete overlayLayers[id];
        }
        return shim;
      },
      moveLayer: function () { return shim; },
      setPaintProperty: function (id, prop, value) {
        if (layers[id]) layers[id].paint[prop] = value;
        if (id === 'alerts-glow' && prop === 'line-width') { glowWidth = value; restyleAlerts(); }
        refreshOverlayStyle(id);
        return shim;
      },
      getPaintProperty: function (id, prop) { return layers[id] && layers[id].paint[prop]; },
      setLayoutProperty: function (id, prop, value) {
        if (layers[id]) layers[id].layout[prop] = value;
        if (prop === 'visibility') { applyAlertVisibility(); applyOverlayVisibility(id); }
        return shim;
      },

      setFeatureState: function (target, state) {
        var s = featureState[target.source] = featureState[target.source] || {};
        var before = alertActive(s[target.id]);
        s[target.id] = Object.assign({}, s[target.id], state);
        if (target.source === 'alerts-source') {
          // Per-feature restyle; labels only move when activation changes.
          restyleAlertFeature(target.id);
          if (before !== alertActive(s[target.id])) rebuildAlertLabels();
        }
        return shim;
      },
      getFeatureState: function (target) {
        var s = featureState[target.source];
        return (s && s[target.id]) || {};
      },
      removeFeatureState: function (target, key) {
        var s = featureState[target.source];
        var before = alertActive(s && s[target.id]);
        if (s && s[target.id]) {
          if (key) delete s[target.id][key]; else delete s[target.id];
        }
        if (target.source === 'alerts-source') {
          restyleAlertFeature(target.id);
          if (before !== alertActive(s && s[target.id])) rebuildAlertLabels();
        }
        return shim;
      },

      setStyle: function () {
        buildBasemap();
        if (veilLayer) veilLayer.setStyle(veilPaint(isDarkNow()));
        if (meshLayer) meshLayer.setStyle(meshPaint(isDarkNow(), map.getZoom()));
        if (borderLL && borderCasing && borderCore) {
          var bp = borderPaints(isDarkNow());
          borderCasing.setStyle({ color: bp.casing.color, opacity: bp.casing.opacity, weight: bp.casing.weight });
          borderCore.setStyle({ color: bp.core.color, opacity: bp.core.opacity, weight: bp.core.weight });
        }
        restyleAlerts();
        setTimeout(function () { fire('style.load'); }, 0);
        return shim;
      },
      isStyleLoaded: function () { return true; },
      loaded: function () { return true; },

      getCenter: function () {
        var c = map.getCenter();
        return makeLngLat(c.lng, c.lat);
      },
      setCenter: function (c) {
        var ll = Array.isArray(c) ? c : [c.lng, c.lat];
        map.setView([ll[1], ll[0]], map.getZoom(), { animate: false });
        return shim;
      },
      getZoom: function () { return map.getZoom(); },
      setZoom: function (z) { map.setZoom(z); return shim; },
      jumpTo: function (o) {
        moveToken++;
        var c = o && o.center ? (Array.isArray(o.center) ? o.center : [o.center.lng, o.center.lat]) : null;
        map.setView(c ? [c[1], c[0]] : map.getCenter(), (o && o.zoom) || map.getZoom(), { animate: false });
        fire('moveend');
        return shim;
      },
      flyTo: function (o) {
        var c = o && o.center ? (Array.isArray(o.center) ? o.center : [o.center.lng, o.center.lat]) : map.getCenter();
        var ll = Array.isArray(c) ? [c[1], c[0]] : [c.lat, c.lng];
        map.flyTo(ll, (o && o.zoom) || map.getZoom(), { duration: 0.8 });
        var token = ++moveToken;
        setTimeout(function () { if (token === moveToken) fire('moveend'); }, 900);
        return shim;
      },
      panBy: function (pt) { map.panBy(pt); return shim; },
      fitBounds: function (b, o) {
        var sw = b.getSouthWest ? b.getSouthWest() : null;
        var ne = b.getNorthEast ? b.getNorthEast() : null;
        var lo = {};
        if (o) {
          var pd = o.padding;
          if (typeof pd === 'number') { lo.paddingTopLeft = [pd, pd]; lo.paddingBottomRight = [pd, pd]; }
          else if (pd) {
            lo.paddingTopLeft = [pd.left || 0, pd.top || 0];
            lo.paddingBottomRight = [pd.right || 0, pd.bottom || 0];
          }
          if (typeof o.maxZoom === 'number') lo.maxZoom = o.maxZoom;
          if (o.animate === false || o.duration === 0) lo.animate = false;
        }
        if (sw && ne) map.fitBounds([[sw.lat, sw.lng], [ne.lat, ne.lng]], lo);
        return shim;
      },
      getBounds: function () {
        var b = map.getBounds();
        return makeLngLatBounds(b.getSouthWest(), b.getNorthEast());
      },
      project: function (c) {
        var ll = Array.isArray(c) ? [c[1], c[0]] : [c.lat, c.lng];
        return map.latLngToContainerPoint(ll);
      },
      unproject: function (pt) {
        var ll = map.containerPointToLatLng([pt.x !== undefined ? pt.x : pt[0], pt.y !== undefined ? pt.y : pt[1]]);
        return makeLngLat(ll.lng, ll.lat);
      },
      queryRenderedFeatures: function (pt, opts) {
        var ll = map.containerPointToLatLng([pt.x !== undefined ? pt.x : pt[0], pt.y !== undefined ? pt.y : pt[1]]);
        return featuresAt({ lng: ll.lng, lat: ll.lat });
      },

      getContainer: function () { return container; },
      getCanvas: function () { return container; },
      getCanvasContainer: function () { return container; },
      resize: function () { map.invalidateSize(); return shim; },
      addControl: function () { return shim; },
      remove: function () { map.remove(); },

      dragPan: handlerStub(function () { map.dragging.enable(); }, function () { map.dragging.disable(); }),
      scrollZoom: handlerStub(function () { map.scrollWheelZoom.enable(); }, function () { map.scrollWheelZoom.disable(); }),
      doubleClickZoom: handlerStub(function () { map.doubleClickZoom.enable(); }, function () { map.doubleClickZoom.disable(); }),
      touchZoomRotate: (function () {
        var h = handlerStub(function () { map.touchZoom.enable(); }, function () { map.touchZoom.disable(); });
        h.disableRotation = function () { return h; };
        h.enableRotation = function () { return h; };
        return h;
      })(),
      boxZoom: handlerStub(function () { map.boxZoom.enable(); }, function () { map.boxZoom.disable(); }),
      keyboard: handlerStub(function () { map.keyboard.enable(); }, function () { map.keyboard.disable(); }),
      dragRotate: handlerStub(function () {}, function () {}),
      touchPitch: handlerStub(function () {}, function () {}),

      getBearing: function () { return 0; },
      getPitch: function () { return 0; },
      setMaxBounds: function () { return shim; },
      // The page's anchor clamp writes transform.center mid-drag. Pan without
      // restarting the gesture (noMoveStart) so the camera stays pinned at the
      // boundary while the drag continues, instead of a setView resetting it.
      transform: {
        get center() { return shim.getCenter(); },
        set center(ll) {
          var c = Array.isArray(ll) ? ll : [ll.lng, ll.lat];
          map.panTo([c[1], c[0]], { animate: false, noMoveStart: true });
        }
      },
      _leaflet: map,
      _fb: {
        // The selection popup already names the zone: drop its duplicate red label.
        suppressLabel: function (name) { suppressedLabel = name; rebuildAlertLabels(); },
        // Centre a point in the open map (above the bottom sheet on phones).
        centerInView: function (ll) {
          var panel = document.getElementById('unified-panel');
          var size = map.getSize();
          var tx = size.x / 2, ty = size.y / 2;
          if (panel && (panel.classList.contains('slim') || panel.classList.contains('full'))) {
            var r = panel.getBoundingClientRect();
            if (r.width && r.height) {
              if (window.innerWidth <= 600) ty = Math.max(60, r.top / 2);
              else if (r.height > size.y * 0.45) tx = Math.max(60, r.left / 2);
            }
          }
          var pt = map.latLngToContainerPoint(ll);
          var dx = pt.x - tx, dy = pt.y - ty;
          if (Math.abs(dx) > 2 || Math.abs(dy) > 2) map.panBy([dx, dy], { animate: true, duration: 0.5 });
        }
      }
    };

    function handlerStub(on, off) {
      return {
        enable: function () { on(); return this; },
        disable: function () { off(); return this; },
        isEnabled: function () { return true; }
      };
    }

    return shim;
  }

  // ----- small maplibregl value types -----

  function makeLngLat(lng, lat) {
    return {
      lng: lng, lat: lat,
      toArray: function () { return [lng, lat]; },
      toString: function () { return 'LngLat(' + lng + ', ' + lat + ')'; },
      wrap: function () { return makeLngLat(lng, lat); },
      distanceTo: function () { return 0; }
    };
  }

  function makeLngLatBounds(sw, ne) {
    var west = sw.lng, south = sw.lat, east = ne.lng, north = ne.lat;
    return {
      extend: function (c) {
        if (c && c.getSouthWest && c.getNorthEast) { this.extend(c.getSouthWest()); return this.extend(c.getNorthEast()); }
        var lng = Array.isArray(c) ? c[0] : c.lng, lat = Array.isArray(c) ? c[1] : c.lat;
        west = Math.min(west, lng); east = Math.max(east, lng);
        south = Math.min(south, lat); north = Math.max(north, lat);
        return this;
      },
      getWest: function () { return west; }, getEast: function () { return east; },
      getSouth: function () { return south; }, getNorth: function () { return north; },
      getSouthWest: function () { return makeLngLat(west, south); },
      getNorthEast: function () { return makeLngLat(east, north); },
      getCenter: function () { return makeLngLat((west + east) / 2, (south + north) / 2); },
      isEmpty: function () { return west > east || south > north; }
    };
  }

  function FbMarker(opts) {
    this._opts = opts || {};
    this._lngLat = [0, 0];
    this._marker = null;
  }
  FbMarker.prototype.setLngLat = function (c) {
    this._lngLat = Array.isArray(c) ? c : [c.lng, c.lat];
    if (this._marker) this._marker.setLatLng([this._lngLat[1], this._lngLat[0]]);
    return this;
  };
  FbMarker.prototype.getLngLat = function () { return makeLngLat(this._lngLat[0], this._lngLat[1]); };
  FbMarker.prototype.addTo = function (mapShim) {
    var map = mapShim._leaflet || mapShim;
    var html = this._opts.element || '';
    if (html && typeof html !== 'string' && (!this._opts.anchor || this._opts.anchor === 'center')) {
      // MapLibre centres the element on the point; Leaflet anchors a divIcon at its top-left.
      var wrap = document.createElement('div');
      wrap.style.cssText = 'position:absolute;left:0;top:0;transform:translate(-50%,-50%)';
      wrap.appendChild(html);
      html = wrap;
    }
    var icon = window.L.divIcon({
      className: 'fb-marker',
      html: html,
      iconSize: [0, 0]
    });
    this._marker = window.L.marker([this._lngLat[1], this._lngLat[0]], {
      icon: icon, interactive: true, keyboard: false
    }).addTo(map);
    return this;
  };
  FbMarker.prototype.remove = function () {
    if (this._marker) { this._marker.remove(); this._marker = null; }
    return this;
  };
  FbMarker.prototype.getElement = function () { return this._opts.element; };
  FbMarker.prototype.togglePopup = function () { return this; };

  function FbPopup(opts) {
    this._opts = opts || {};
    this._content = null;
    this._popup = null;
    this._lngLat = [0, 0];
  }
  FbPopup.prototype.setLngLat = function (c) {
    this._lngLat = Array.isArray(c) ? c : [c.lng, c.lat];
    if (this._popup) this._popup.setLatLng([this._lngLat[1], this._lngLat[0]]);
    return this;
  };
  FbPopup.prototype.setDOMContent = function (el) { this._content = el; return this; };
  FbPopup.prototype.setHTML = function (h) { this._content = h; return this; };
  FbPopup.prototype.setText = function (t) { this._content = escapeHtmlPop(t); return this; };
  FbPopup.prototype.addTo = function (mapShim) {
    var map = mapShim._leaflet || mapShim;
    this._popup = window.L.popup({
      closeButton: this._opts.closeButton !== false,
      closeOnClick: this._opts.closeOnClick !== false,
      className: this._opts.className || '',
      offset: this._opts.offset ? window.L.point(this._opts.offset[0], this._opts.offset[1]) : undefined
    })
      .setLatLng([this._lngLat[1], this._lngLat[0]])
      .setContent(this._content || '')
      .openOn(map);
    if (this._opts.className === 'selected-label' && mapShim._fb) {
      this._fbShim = mapShim;
      var nm = typeof this._content === 'string' ? this._content : (this._content && this._content.textContent) || '';
      mapShim._fb.suppressLabel(nm);
      mapShim._fb.centerInView([this._lngLat[1], this._lngLat[0]]);
    }
    return this;
  };
  FbPopup.prototype.remove = function () {
    if (this._popup) { this._popup.remove(); this._popup = null; }
    if (this._fbShim) { var sh = this._fbShim; this._fbShim = null; sh._fb.suppressLabel(null); }
    return this;
  };
  FbPopup.prototype.isOpen = function () { return !!this._popup; };
  function escapeHtmlPop(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function installMaplibreglShim() {
    var g = window.maplibregl = window.maplibregl || {};
    g.Marker = FbMarker;
    g.Popup = FbPopup;
    g.LngLat = function (lng, lat) { return makeLngLat(lng, lat); };
    g.LngLatBounds = function (sw, ne) {
      return makeLngLatBounds(
        sw ? (Array.isArray(sw) ? { lng: sw[0], lat: sw[1] } : sw) : { lng: Infinity, lat: Infinity },
        ne ? (Array.isArray(ne) ? { lng: ne[0], lat: ne[1] } : ne) : { lng: -Infinity, lat: -Infinity }
      );
    };
    g.NavigationControl = function () {};
    g.AttributionControl = function () {};
    g.addProtocol = function () {};
    g.setRTLTextPlugin = function () {};
    g.Map = function (options) { return createMap(options); };
    return g;
  }

  if (needed) installMaplibreglShim();

  window.__redmapFallback = {
    active: needed,
    forced: forced,
    createMap: createMap,
    installMaplibreglShim: installMaplibreglShim,
    helpers: {
      webglAvailable: webglAvailable,
      fallbackRequested: fallbackRequested,
      buildFlavor: buildFlavor,
      WARM: WARM,
      patchLabelRules: patchLabelRules,
      patchBoundaryRules: patchBoundaryRules,
      meshPaint: meshPaint,
      veilPaint: veilPaint,
      borderPaints: borderPaints,
      piecewise: piecewise,
      pointInRing: pointInRing,
      ringCentroid: ringCentroid,
      insidePolygon: insidePolygon,
      interiorPoint: interiorPoint,
      evalExpr: evalExpr,
      filterMatch: filterMatch,
      overlayStyle: overlayStyle,
      isOverlayLayerDef: isOverlayLayerDef,
      makeRecoveringSource: makeRecoveringSource,
      pmtilesDefault: 'https://assets.redmap.dev/middle-east.slim-20261102.pmtiles',
      pmtilesOriginal: PMTILES_ORIGINAL_URL,
      attribution: ATTRIBUTION,
      bannerText: BANNER_TEXT,
      installBanner: installBanner
    }
  };
})();
