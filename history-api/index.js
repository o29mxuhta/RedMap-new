const corsHeaders={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"GET, OPTIONS","Access-Control-Allow-Headers":"Content-Type"};
const ALLOWED_ORIGINS = new Set(['https://redmap.me', 'https://redmap.dev']);
async function withAllowedCors(request) {
    const origin = request.headers.get('Origin');
    if (origin && !ALLOWED_ORIGINS.has(origin)) return new Response('Origin not allowed', {status:403,headers:{Vary:'Origin'}});
    const response = await handleRequest(request);
    const headers = new Headers(response.headers);
    headers.delete('Access-Control-Allow-Origin');
    if (origin) headers.set('Access-Control-Allow-Origin',origin);
    headers.set('Vary','Origin');
    return new Response(response.body,{status:response.status,headers});
}
addEventListener('fetch',event=>event.respondWith(withAllowedCors(event.request)));
async function handleRequest(request){
 const url=new URL(request.url);const pathname=url.pathname.toLowerCase();
 if(request.method==='OPTIONS') return new Response(null,{status:204,headers:corsHeaders});
 if(request.method!=='GET') return archiveResponse(JSON.stringify({error:'Method Not Allowed'}),405);
 if(pathname==='/api/day-history'||pathname==='/api2/day-history') return serveArchiveDay(url);
 if(pathname==='/api/history-range'||pathname==='/api2/history-range') return serveArchiveRange();
 return archiveResponse(JSON.stringify({error:'Not Found'}),404);
}

// Alerts from 23:00 are stored in the NEXT day's file (r2DateKey in the
// ingestion worker moves them there), so every requested date also reads its
// next-day file. Only that date's own late-evening records come back: the next
// file also holds the following day's ordinary alerts, which do not belong in
// this day's history. Damaged lines are skipped - the caller's parser already
// tolerates a partially damaged file.
function lateEveningRecords(text, date) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    const body = t.endsWith(',') ? t.slice(0, -1) : t;
    let rec;
    try { rec = JSON.parse(body); } catch (err) { continue; }
    const when = rec && typeof rec.alertDate === 'string' ? rec.alertDate : '';
    if (when.slice(0, 10) === date && when.slice(11, 13) === '23') out.push(body + ',\n');
  }
  return out.join('');
}

function jsonlToArray(text) {
  const trimmed = text.replace(/^﻿/, '').trimEnd();
  if (!trimmed) return { body: '[]', recovered: false };

  const candidate = '[' + (trimmed.endsWith(',') ? trimmed.slice(0, -1) : trimmed) + ']';
  try {
    JSON.parse(candidate);
    return { body: candidate, recovered: false };
  } catch {
    // Salvage path: keep every line that parses, drop only the damaged ones.
    const entries = [];
    let dropped = 0;
    for (const rawLine of trimmed.split('\n')) {
      const line = rawLine.trim().replace(/,$/, '');
      if (!line) continue;
      try {
        entries.push(JSON.parse(line));
      } catch {
        dropped++;
      }
    }
    return { body: JSON.stringify(entries), recovered: true, dropped };
  }
}


function archiveResponse(body, status=200, cacheControl="no-store") {
    return new Response(body,{status,headers:{...corsHeaders,"Content-Type":"application/json; charset=utf-8","Cache-Control":cacheControl}});
}
async function serveArchiveDay(url) {
    const date=url.searchParams.get("date");
    if(!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return archiveResponse(JSON.stringify({error:"Bad Request: ?date=YYYY-MM-DD required"}),400);
    if(typeof HISTORY_BUCKET === "undefined") return archiveResponse(JSON.stringify({error:"Archive unavailable"}),503);
    try {
        const todayIsrael = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Jerusalem'}).format(new Date());
        const obj=await HISTORY_BUCKET.get(`${date}.jsonl`);
        let text = obj ? await obj.text() : '';
        // Late-evening (23:00) alerts of this date live in the next day's file,
        // for past days as well as today. Merge only that slice of it.
        try {
            const next = new Date(`${date}T12:00:00Z`);
            next.setUTCDate(next.getUTCDate() + 1);
            const nextObj = await HISTORY_BUCKET.get(`${next.toISOString().slice(0,10)}.jsonl`);
            if (nextObj) {
                const late = lateEveningRecords(await nextObj.text(), date);
                if (late) text += (text && !text.endsWith('\n') ? '\n' : '') + late;
            }
        } catch (err) { /* best effort: never fail this day over it */ }
        if(!obj && !text) return date === todayIsrael ? archiveResponse('[]',200,'public, max-age=60') : archiveResponse(JSON.stringify({error:"Not Found"}),404);
        const result=jsonlToArray(text);
        return archiveResponse(result.body,200,result.recovered?"public, max-age=60":(date < todayIsrael?"public, max-age=3600":"public, max-age=60"));
    } catch { return archiveResponse(JSON.stringify({error:"Archive unavailable"}),502); }
}
async function serveArchiveRange() {
    if(typeof HISTORY_BUCKET === "undefined") return archiveResponse(JSON.stringify({error:"Archive unavailable"}),503);
    try {
        const obj=await HISTORY_BUCKET.get("meta/history-range.json");
        if(!obj) return archiveResponse(JSON.stringify({error:"Range metadata missing"}),503);
        const cfg=JSON.parse(await obj.text());
        if(!/^\d{4}-\d{2}-\d{2}$/.test(cfg.minDate||"")) return archiveResponse(JSON.stringify({error:"Invalid range metadata"}),502);
        return archiveResponse(JSON.stringify({minDate:cfg.minDate, coverage:cfg.coverage}),200,"public, max-age=300");
    } catch { return archiveResponse(JSON.stringify({error:"Archive unavailable"}),502); }
}
