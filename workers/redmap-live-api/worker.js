const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Expose-Headers": "X-Upstream-Status, X-Source-Checked-At, X-Source-Request-Id, X-Upstream-Target, X-Cache",
};

const orefHeaders = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    "Referer": "https://www.oref.org.il/",
    "Accept": "application/json, text/plain, */*",
    "X-Requested-With": "XMLHttpRequest",
    "Connection": "keep-alive"
};

// Short edge cache: collapses simultaneous client polls into one upstream
// request, lowering request volume against oref.org.il. Only validated 200
// payloads are cached, for 4 seconds. 403/5xx/502 responses are never cached
// and pass through unchanged, so a blocked or broken upstream still surfaces
// as an error, never as "no alerts".
const EDGE_CACHE_CONTROL = 's-maxage=4, max-age=3';

// In-flight upstream fetches, keyed like the edge cache: polls that arrive
// while one upstream fetch is still running share it instead of each fetching
// Oref on their own. Module scope persists across requests within an isolate.
const INFLIGHT_UPSTREAM = new Map();
// Highest generation started per key. Only the newest generation may write the
// edge cache, so a slow fetch that started earlier can never replace a fresher
// snapshot that a later generation already cached.
const INFLIGHT_GENERATION = new Map();
// How long a joining request waits on a shared fetch before treating it as
// abandoned: its originating request is gone, so its promise can never settle.
// The originator itself waits on its own fetch with no timeout.
const INFLIGHT_JOIN_TIMEOUT_MS = 5000;

// Starts one upstream fetch and publishes it as the current in-flight entry.
// The entry's promise is pre-handled so a request that stops waiting on it
// (join timeout) never surfaces as an unhandled rejection.
function beginInflight(key, pathname) {
    const generation = (INFLIGHT_GENERATION.get(key) || 0) + 1;
    INFLIGHT_GENERATION.set(key, generation);
    const entry = { generation, promise: fetchUpstreamSnapshot(pathname) };
    entry.promise.catch(() => {});
    INFLIGHT_UPSTREAM.set(key, entry);
    return entry;
}

// Drops an entry only if it is still the one this request owns: a newer
// generation may already have replaced it, and deleting that would make the
// next poll start a duplicate upstream fetch.
function releaseInflight(key, entry) {
    if (entry && INFLIGHT_UPSTREAM.get(key) === entry) INFLIGHT_UPSTREAM.delete(key);
}

// Awaits a shared fetch without hanging on one whose originating request is
// gone. Resolves to the snapshot, or to undefined when the fetch failed or
// never settled within INFLIGHT_JOIN_TIMEOUT_MS.
function waitForInflight(entry) {
    if (!entry) return Promise.resolve(undefined);
    let timer;
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(undefined), INFLIGHT_JOIN_TIMEOUT_MS); });
    return Promise.race([entry.promise, timeout]).then(
        snapshot => { clearTimeout(timer); return snapshot; },
        () => { clearTimeout(timer); return undefined; }
    );
}

const EMPTY_JSON_BODY = new TextEncoder().encode('[]').buffer;

// Builds one response from a shared (cached or coalesced) upstream snapshot and
// applies the per-request decoration: the X-Cache mark and the _source_request
// echo. X-Source-Request-Id always comes from THIS request, never from the id
// another request cached or started with. X-Source-Checked-At is left as stored:
// it is when the upstream was actually checked, so clients can see the data age.
function serveSharedSnapshot(status, body, headers, url, cacheMark) {
    const respHeaders = new Headers(headers);
    respHeaders.set('X-Cache', cacheMark);
    respHeaders.delete('X-Source-Request-Id');
    const requestId = url.searchParams.get('_source_request');
    if (requestId && /^[a-zA-Z0-9-]{16,100}$/.test(requestId)) respHeaders.set('X-Source-Request-Id', requestId);
    // Null-body statuses (204 etc.) reject a non-null body, even an empty one.
    const nullBody = [101, 204, 205, 304].includes(status) ? null : body;
    return new Response(nullBody, { status, headers: respHeaders });
}

// One upstream fetch for an Oref proxy endpoint: tries the documented paths in
// order, falling through only on 404, and validates the payload. Returns a plain
// snapshot that concurrent requests can share and the edge cache can store.
// Errors pass through unchanged with Cache-Control: no-store and are never
// cacheable, so a blocked upstream surfaces as an error, never as "no alerts".
async function fetchUpstreamSnapshot(pathname) {
    const targets = pathname.includes('alert')
        ? ["https://www.oref.org.il/warningMessages/alert/Alerts.json", "https://www.oref.org.il/WarningMessages/alert/alerts.json"]
        : [
            "https://www.oref.org.il/warningMessages/alert/History/AlertsHistory.json",
            "https://www.oref.org.il/WarningMessages/History/AlertsHistory.json",
            "https://www.oref.org.il/WarningMessages/alert/History/AlertsHistory.json"
        ];
    // Try each documented path; move on only when Oref answers 404. Any other
    // status (including 403/5xx) is returned unchanged so errors stay visible.
    let response = null;
    let targetIndex = 0;
    for (let i = 0; i < targets.length; i++) {
        targetIndex = i;
        response = await fetch(targets[i], {
            headers: orefHeaders,
            cf: { mirage: true, scrapeShield: true } // Cloudflare-specific bypass rules
        });
        if (response.status !== 404) break;
    }

    const body = await response.arrayBuffer();
    const headers = { ...corsHeaders, 'Content-Type': 'application/json', 'X-Upstream-Status': String(response.status), 'X-Upstream-Target': String(targetIndex) };
    if (!response.ok) {
        headers['Cache-Control'] = 'no-store';
        return { status: response.status, body, headers, cacheable: false };
    }
    const text = new TextDecoder().decode(body).replace(/^\ufeff/, '').trim();
    const quietRollingHistory = response.status === 200 && !text && (pathname === '/api/history' || pathname === '/api2/history');
    let parsed;
    try { parsed = quietRollingHistory ? [] : (text ? JSON.parse(text) : null); }
    catch (err) {
        headers['Cache-Control'] = 'no-store';
        return { status: 502, body: new TextEncoder().encode(JSON.stringify({ error: 'Invalid upstream JSON' })).buffer, headers, cacheable: false };
    }
    const isAlerts = pathname.includes('alert');
    const records = Array.isArray(parsed) ? parsed : [parsed];
    const valid = isAlerts
        ? (!text || (records.every(item => item && typeof item === 'object' && Array.isArray(item.data) && item.data.every(location => typeof location === 'string'))))
        : (Array.isArray(parsed) && parsed.every(item => item && typeof item === 'object' && (typeof item.data === 'string' || Array.isArray(item.data)) && typeof item.alertDate === 'string'));
    if (!valid) {
        headers['Cache-Control'] = 'no-store';
        return { status: 502, body: new TextEncoder().encode(JSON.stringify({ error: 'Invalid upstream payload' })).buffer, headers, cacheable: false };
    }
    headers['X-Source-Checked-At'] = new Date().toISOString();
    // Only status-200 snapshots are cacheable: any other 2xx (e.g. 204) passes
    // through with no-store, so a cache hit can never misreport its status.
    const cacheable = response.status === 200;
    headers['Cache-Control'] = cacheable ? EDGE_CACHE_CONTROL : 'no-store';
    return { status: response.status, body: quietRollingHistory ? EMPTY_JSON_BODY : body, headers, cacheable };
}

const ALLOWED_ORIGINS = new Set(['https://redmap.me', 'https://redmap.dev', 'https://dev.redmap.me']);
const PREVIEW_HOST_SUFFIX = '.claude-test-lmz.pages.dev';
function isAllowedOrigin(origin) {
    if (ALLOWED_ORIGINS.has(origin)) return true;
    try {
        const u = new URL(origin);
        if (u.origin !== origin || u.protocol !== 'https:' || u.username || u.password || u.port) return false;
        return u.hostname === 'claude-test-lmz.pages.dev' || u.hostname.endsWith(PREVIEW_HOST_SUFFIX);
    } catch (e) {
        return false;
    }
}
async function withAllowedCors(request, event) {
    const origin = request.headers.get('Origin');
    if (origin && !isAllowedOrigin(origin)) return new Response('Origin not allowed', {status:403,headers:{Vary:'Origin'}});
    const response = await handleRequest(request, event);
    const headers = new Headers(response.headers);
    headers.delete('Access-Control-Allow-Origin');
    if (origin) headers.set('Access-Control-Allow-Origin',origin);
    headers.set('Vary','Origin');
    return new Response(response.body,{status:response.status,headers});
}
addEventListener('fetch',event=>event.respondWith(withAllowedCors(event.request,event)));

async function handleRequest(request, event) {
    if (request.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

    const url = new URL(request.url);
    const pathname = url.pathname.toLowerCase();

    try {
        if (request.method !== "GET") return new Response("Method Not Allowed", {status:405,headers:{...corsHeaders,Allow:"GET, OPTIONS"}});
        // ==========================================
        // 1. OREF PROXY (Stealth Tunnel)
        // ==========================================
        if (['/api/alerts','/api2/alerts','/api/history','/api2/history'].includes(pathname)) {
            const edgeCache = (typeof caches !== 'undefined' && caches.default) ? caches.default : null;
            // Cache by path only: the client appends cache-busting query params
            // (_=timestamp, _source_request, debugapi) that would make every key
            // unique and the cache would never hit. These endpoints ignore the
            // query string entirely.
            const edgeCacheKey = url.origin + pathname;
            if (edgeCache) {
                try {
                    const cached = await edgeCache.match(edgeCacheKey);
                    if (cached) return serveSharedSnapshot(cached.status, await cached.arrayBuffer(), cached.headers, url, 'HIT');
                } catch (cacheErr) {
                    console.warn('edge cache match failed:', cacheErr);
                    // a cache failure falls through to a live fetch
                }
            }

            // A coalesced fetch can outlive the request that started it. Once
            // that request ends, its promise can never settle (Workers drops
            // the settlement), so awaiting it from a later request throws
            // "This promise was created by a request that has since ended" and
            // the key stays poisoned until the isolate is recycled - which is
            // exactly how /api/alerts returned 500 for minutes on 2027-01-02.
            // Two guards: expire stale entries, and on any await failure drop
            // the entry and fetch for this request ourselves.
            // A coalesced fetch can outlive the request that started it. Once
            // that request ends, its promise can never settle (Workers drops
            // the settlement), so awaiting it from a later request throws
            // "This promise was created by a request that has since ended" and
            // the key stays poisoned until the isolate is recycled - which is
            // exactly how /api/alerts returned 500 for minutes on 2027-01-02.
            // Guards: the originator owns its own fetch; a joining request that
            // finds the shared fetch dead publishes ONE replacement that every
            // other poll joins; and only the newest generation writes the edge
            // cache, so a slow fetch cannot overwrite a fresher snapshot.
            const existing = INFLIGHT_UPSTREAM.get(edgeCacheKey);
            const isOriginator = !existing;
            let entry = existing || beginInflight(edgeCacheKey, pathname);
            let startedFetch = isOriginator;
            let snapshot;
            if (isOriginator) {
                // This request is alive, so its own fetch will settle.
                try {
                    snapshot = await entry.promise;
                } finally {
                    releaseInflight(edgeCacheKey, entry);
                }
            } else {
                snapshot = await waitForInflight(entry);
                if (!snapshot) {
                    // The shared fetch is dead (or never settled). Join the
                    // replacement if another poll already published one, else
                    // publish it ourselves - one retry, shared by everyone.
                    releaseInflight(edgeCacheKey, entry);
                    const current = INFLIGHT_UPSTREAM.get(edgeCacheKey);
                    if (current && current.generation > entry.generation) {
                        entry = current;
                    } else {
                        entry = beginInflight(edgeCacheKey, pathname);
                        startedFetch = true;
                    }
                    try {
                        snapshot = await entry.promise;
                    } finally {
                        releaseInflight(edgeCacheKey, entry);
                    }
                }
            }

            if (snapshot.cacheable && edgeCache && event && typeof event.waitUntil === 'function'
                && entry.generation === INFLIGHT_GENERATION.get(edgeCacheKey)) {
                event.waitUntil(edgeCache.put(edgeCacheKey, new Response(snapshot.body, { status: snapshot.status, headers: snapshot.headers })));
            }
            return serveSharedSnapshot(snapshot.status, snapshot.body, snapshot.headers, url, startedFetch ? 'MISS' : 'HIT');
        }

        return new Response(JSON.stringify({ error: "Not Found: " + pathname }), { status: 404, headers: corsHeaders });

    } catch (err) {
        return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: corsHeaders });
    }
}
