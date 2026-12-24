const https = require("https");
const { URL } = require("url");
const { PARSERS, CATEGORIES } = require("./_lib/parse-specs");
const { nameFilter, joinMarks } = require("./_lib/name-filter");
const { dropElacSeries } = require("./_lib/brands");

// Search component_specs by name for the compatibility checker and return the
// numbers it needs, parsed from the free-text specs. GET ?kind=amp|speaker|
// cartridge|phono|source|ampin&q=<text>. Read-only; uses the same anon key as the other functions.

const headers = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
  "Cache-Control": "public, max-age=300"
};

function fetchRows(path, timeoutMs) {
  return new Promise((resolve, reject) => {
    const { hostname, pathname, search } = new URL(`${process.env.SUPABASE_URL}${path}`);
    const req = https.request({
      hostname, path: pathname + search, method: "GET",
      headers: {
        "apikey": process.env.SUPABASE_ANON_KEY,
        "Authorization": `Bearer ${process.env.SUPABASE_ANON_KEY}`
      }
    }, res => {
      let d = "";
      res.setEncoding("utf8");
      res.on("data", c => d += c);
      res.on("end", () => {
        try {
          const rows = JSON.parse(d);
          if (Array.isArray(rows)) return resolve(rows);
        } catch {}
        reject(new Error("Database error"));
      });
    });
    req.on("error", reject);
    req.setTimeout(timeoutMs, () => { req.destroy(); reject(new Error("Database timeout")); });
    req.end();
  });
}

exports.handler = async (event) => {
  if (event.httpMethod !== "GET") return { statusCode: 405, headers, body: JSON.stringify({ error: "Method not allowed" }) };

  const { kind, q } = event.queryStringParameters || {};
  const parse = PARSERS[kind];
  if (!parse) return { statusCode: 400, headers, body: JSON.stringify({ error: "Unknown kind" }) };

  // Every word must appear in the name; strip characters PostgREST treats as syntax.
  const words = joinMarks(dropElacSeries(String(q || ""))).replace(/^\s*(?:b\s*&\s*w|b\s+and\s+w|bw|bowers\s*(?:&|and)?\s*wilkins)(?=[\s-]|$)/i, "Bowers Wilkins").replace(/^\s*arc(?=[\s-]|$)/i, "Audio Research").replace(/[*,()%\\"]/g, " ").trim().split(/\s+/).filter(Boolean).slice(0, 4)
    .map(w => /^trio$/i.test(w) ? "Kenwood" : w); // Trio = Kenwood's home-market brand; B&W/BW = Bowers & Wilkins, ARC = Audio Research (above)
  const filters = words.map(nameFilter).filter(Boolean);
  if (!filters.length || words.join("").length < 2) return { statusCode: 200, headers, body: JSON.stringify({ results: [] }) };

  const filter = `and=(${filters.join(",")})`;
  // 51 rows (e.g. all KEF) have no category; include them, but below keep only
  // those whose specs actually parse for this kind.
  const cats = `or=(category.in.(${CATEGORIES[kind].join(",")}),category.is.null)`;

  // The amp+speakers check needs rated power. Preamps, headphone amps and amps
  // whose specs give no power figure share the "amplifier" category; hide them
  // there (fetch extra rows so up to 8 remain) and say how many were hidden.
  const needsPower = kind === "amp";
  try {
    const rows = await fetchRows(`/rest/v1/component_specs?select=name,category,specs&${cats}&${filter}&order=name&limit=${needsPower ? 30 : 8}`, 4000);
    const all = rows
      .map(r => ({ name: r.name, category: r.category, values: parse(r.specs) }))
      .filter(r => r.category || r.values);
    const kept = needsPower ? all.filter(r => r.values && (r.values.power8 != null || r.values.power4 != null)) : all;
    const results = kept.slice(0, 8).map(({ name, values }) => ({ name, values }));
    return { statusCode: 200, headers, body: JSON.stringify({ results, hidden: all.length - kept.length }) };
  } catch (e) {
    return { statusCode: 500, headers: { ...headers, "Cache-Control": "no-store" }, body: JSON.stringify({ error: e.message }) };
  }
};
