const https = require("https");
const zlib = require("zlib");
const { URL } = require("url");

// Verified-spec DB (Supabase component_specs), shared by analyze-specs.js and
// compare.js. Matching needs only the row names, so a cold start pages in the
// names alone (~110 kB at 7,300 rows, against ~7 MB with every spec sheet) and
// the specs and product-page URLs of the matched rows come in one small
// second query. Both requests ask for gzip.

// Module-level cache — persists across warm Lambda invocations (~5 min TTL)
const CACHE_TTL = 5 * 60 * 1000;
let _names = null;     // { [row name]: null }: the key set findCorrection() matches on
let _namesAt = 0;
let _rows = new Map(); // row name -> { specs, source_url }, emptied when the names refresh

// The Data API caps every response at the project's "Max rows" setting (1000),
// and past that rows would silently drop out of matching. count=exact puts the
// table total in Content-Range, so paging stops on the real row count whatever
// the cap is set to.
const NAME_PAGE = 1000;

function get(query, timeoutMs, wantCount) {
  return new Promise((resolve) => {
    const { hostname, pathname, search } = new URL(`${process.env.SUPABASE_URL}/rest/v1/component_specs?${query}`);
    const headers = {
      "apikey": process.env.SUPABASE_ANON_KEY,
      "Authorization": `Bearer ${process.env.SUPABASE_ANON_KEY}`,
      "Accept-Encoding": "gzip"
    };
    if (wantCount) headers.Prefer = "count=exact";
    const req = https.request({ hostname, path: pathname + search, method: "GET", headers }, res => {
      const body = /gzip/i.test(res.headers["content-encoding"] || "") ? res.pipe(zlib.createGunzip()) : res;
      let d = "";
      body.setEncoding("utf8");
      body.on("data", c => d += c);
      body.on("error", () => resolve(null));
      body.on("end", () => {
        try {
          const rows = JSON.parse(d);
          const total = parseInt(String(res.headers["content-range"] || "").split("/")[1], 10);
          if (Array.isArray(rows) && (!wantCount || Number.isFinite(total))) return resolve({ rows, total });
        } catch {}
        resolve(null); // HTTP error body, non-array payload, missing count, or parse failure
      });
    });
    req.on("error", () => resolve(null));
    req.setTimeout(timeoutMs, () => { req.destroy(); resolve(null); });
    req.end();
  });
}

// One timeout budget covers all pages, so the retry in getCorrections() keeps
// its worst case. The first page gives the row count; the rest are fetched in
// parallel.
async function fetchNames(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  const page = o => get(`select=name&order=name&limit=${NAME_PAGE}&offset=${o}`, Math.max(deadline - Date.now(), 1), true);
  const first = await page(0);
  if (!first) return null;
  const rows = [...first.rows];
  if (first.rows.length > 0 && rows.length < first.total) {
    if (deadline - Date.now() <= 0) return null;
    const offsets = [];
    for (let o = first.rows.length; o < first.total; o += first.rows.length) offsets.push(o);
    const pages = await Promise.all(offsets.map(page));
    if (pages.some(p => !p)) return null;
    for (const p of pages) rows.push(...p.rows);
  }
  return Object.fromEntries(rows.map(r => [r.name, null]));
}

// Returns { corrections, ok }: corrections has every row name as a key (values
// are null until loadRows() fills in specs). ok=false means the DB could not be
// reached AND no cached copy exists.
async function getCorrections() {
  if (_names && Date.now() - _namesAt < CACHE_TTL) return { corrections: _names, ok: true };

  // Real failures (paused DB, auth/HTTP errors) return fast, so one retry is cheap
  // and recovers transient blips. Only retry when the first attempt failed quickly,
  // so two slow waits can never stack.
  const t0 = Date.now();
  let names = await fetchNames(3500);
  if (!names && Date.now() - t0 < 1500) names = await fetchNames(2500);

  if (names) {
    _names = names;
    _namesAt = Date.now();
    _rows = new Map();
    return { corrections: _names, ok: true };
  }
  // A stale cache is still real data and beats guessing.
  if (_names) return { corrections: _names, ok: true };
  return { corrections: {}, ok: false };
}

// Specs and source_url for the given row names, as a Map. Rows already fetched
// since the names last refreshed come from memory. Returns null if the DB
// could not be reached for rows not in memory.
async function loadRows(names, timeoutMs = 3000) {
  const want = [...new Set(names)].filter(n => !_rows.has(n));
  if (want.length) {
    // PostgREST in-list: double-quote each name, escaping \ and ".
    const list = want.map(n => '"' + n.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"').join(",");
    const res = await get(`select=name,specs,source_url&name=in.(${encodeURIComponent(list)})`, timeoutMs, false);
    if (!res) return null;
    for (const r of res.rows) _rows.set(r.name, { specs: r.specs, source_url: r.source_url });
  }
  return new Map(names.filter(n => _rows.has(n)).map(n => [n, _rows.get(n)]));
}

module.exports = { getCorrections, loadRows };
