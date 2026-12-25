#!/usr/bin/env node
// Writes netlify/functions/_lib/upgrade-index.json: the integrated amplifiers and
// passive main speakers in component_specs that the upgrade advisor may suggest,
// with the few numbers it filters on. Run with the manufacturer index by
// .github/workflows/brands.yml, and by hand after loading a brand.
//
//   SUPABASE_URL=... SUPABASE_ANON_KEY=... node scripts/build-upgrade-index.js
//
// Rows are left out unless the sheet shows what they are: the database keeps power
// amps, receivers and preamps in one "amplifier" category, and centers, in-walls,
// drivers and active speakers in "speaker". A miss only shortens the list.

const fs = require("fs");
const path = require("path");
const { parseAmp, parseSpeaker } = require("../netlify/functions/_lib/parse-specs");
const { ampLoad, readablePower } = require("../netlify/functions/analyze-summary");

const FILE = path.join(__dirname, "..", "netlify", "functions", "_lib", "upgrade-index.json");
const PAGE = 500;

async function fetchRows() {
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error("Set SUPABASE_URL and SUPABASE_ANON_KEY");
  const rows = [];
  for (let offset = 0; ; offset += PAGE) {
    const res = await fetch(`${url}/rest/v1/component_specs?select=name,category,specs,source_url&category=in.(amplifier,speaker)&order=name&limit=${PAGE}&offset=${offset}`,
      { headers: { apikey: key, Authorization: `Bearer ${key}` } });
    if (!res.ok) throw new Error(`component_specs failed: HTTP ${res.status} ${await res.text()}`);
    const page = await res.json();
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

const entries = r => Object.entries(r.specs || {}).map(([k, v]) => [String(k), String(v == null ? "" : v)]);
// What the sheet calls the product: its name and any type/description rows.
const kindText = (r, es) => [r.name, ...es.filter(([k]) => /^(type|.*\btype|category|description|design|product|form|configuration|model type)$/i.test(k)).map(([, v]) => v)].join(" | ");

// Not main speakers (or not plain integrated amps), but the sheet doesn't say so: centers,
// surrounds, on-wall, Atmos and outdoor models, and AV receivers, by model name.
const NOT_MAIN = new RegExp([
  "^ELAC (CCS|D?U?D?CR?\\d|VCC|OD-|OW-|DOW|SB-?\\w|WS|VWS)", "^Wharfedale .* CS?$", "^Klipsch .*\\d(C|S|D|FA)( II)?$", "^Klipsch (THX|RC-)",
  "^KEF (Q[468] |R[268] |Reference [24] |T\\d|LS50C)", "^Monitor Audio .* (FX|AMS|C\\d+)\\b", "^Bowers & Wilkins (HTM|M-1)", "Elevation$",
  "^Focal (Theva N°3-D|Sib)", "^Polk Audio ((\\d+C?|80 F/X)-(LS|RT)|MC|V|OWM|TL|RC|Atrium|CSI A[46]$|T30$|Signature S3[05]$)", "^Bryston (AC-1|TC-1)",
  "^Cambridge Audio (SX70|Minx|MSX|ES)", "^Totem (Tribe|KIN)", "^Sonus Faber (Vox|.* (Wall|W)$)", "^Triangle Borea BR(A|C)", "^RSL (CG|Outsiders)",
  "^Emotiva Airmotiv Vaulta", "^Q Acoustics (3090|5090|Concept 90)", "^Rotel Amora"
].join("|"), "i");
const NOT_INTEGRATED = /^Marantz (Cinema|SR|AV)|CXR\d|-HA\d|^Rolls |HEOS|CI-Uniti/i;
// Vintage ranges whose sheets came from somewhere other than audio-database.com.
const VINTAGE = /^(Pioneer|Kenwood|Sansui) |^Technics SU-V|^Yamaha (CA-|NS-(333|555|777))/i;

// "old" = vintage or discontinued, "current" = the maker listed it as current, "" = the sheet doesn't say.
function status(r, es) {
  const st = (es.find(([k]) => /production status|^status$|availability/i.test(k)) || [])[1] || "";
  if (VINTAGE.test(r.name)) return "old";
  if (/audio-database|web\.archive/i.test(r.source_url || "") || /discontinued|legacy|previous|archive|vintage/i.test(st)) return "old";
  if (es.some(([k, v]) => /release|introduced|year|era|produced/i.test(k) && /\b(19[4-9]\d|200\d|201[0-4])\b/.test(v))) return "old";
  return /current/i.test(st) ? "current" : "";
}

function integratedAmp(r, es) {
  if (NOT_INTEGRATED.test(r.name)) return false;
  const kind = kindText(r, es);
  if (/integrated/i.test(kind) && !/receiver|headphone amp/i.test(r.name)) return true;
  if (/power amp|monoblock|mono block|\bmono\b|pre-?amp|headphone|receiver|\bA\/?V\b|surround|multi-?(channel|room|zone)|\b[3-9]\.\d|\bsub(woofer)?\b|dsp|processor|module|board|dynamic power|stereo power/i.test(kind)) return false;
  // Otherwise it needs a volume control or several source inputs to be an integrated amplifier.
  const all = es.map(([k, v]) => `${k}: ${v}`).join("\n");
  return /tone control|\bphono\b|(analogu?e|line|audio|digital)[^\n]{0,20}inputs?[^\n]{0,20}:[^\n]*(rca|x|coax|optical|aux)|volume control|bluetooth/i.test(all) && !/power amp(lifier)? ?(only|type)/i.test(all);
}

function mainSpeaker(r, es) {
  if (NOT_MAIN.test(r.name)) return false;
  const kind = kindText(r, es);
  if (/cent(er|re)|\bC(C|S)?\d|\.C\b|surround|height|atmos|in-?wall|in-?ceiling|ceiling|architect|install|outdoor|garden|patio|landscape|sound ?bar|\bsub|satellite|on-?wall|tweeter|woofer|driver|horn|raw|mid-?range|full-?range unit|unit\b|compression|network|crossover|PA\b|pro(fessional)? |stage|monitor speaker system \(pro|car\b|marine|computer|portable|headphone/i.test(kind)) return false;
  const all = es.map(([k, v]) => `${k}: ${v}`).join("\n");
  return !/\b(active|powered|wireless|bluetooth|self-powered|bi-?amplified|built-in amp)|amplifier (output|power output|class)|power consumption|in-?wall|in-?ceiling|cut-?out/i.test(all);
}

function build(rows) {
  const amps = [], speakers = [];
  for (const r of rows) {
    const es = entries(r), st = status(r, es);
    if (r.category === "amplifier") {
      const p = parseAmp(Object.fromEntries(es.map(readablePower)));
      const watts = p && (p.power8 || p.power4 / 2);
      if (watts >= 5 && watts <= 500 && integratedAmp(r, es)) amps.push({ name: r.name, watts, ohm4: ampLoad(es.map(readablePower)).rated, status: st });
    } else {
      const p = parseSpeaker(r.specs);
      if (p && p.sensitivity && p.nominal && mainSpeaker(r, es)) speakers.push({ name: r.name, db: p.sensitivity, nominal: p.nominal, min: p.minimum, status: st });
    }
  }
  return { amps, speakers };
}

if (require.main === module) {
  fetchRows().then(rows => {
    const out = build(rows);
    if (out.amps.length < 100 || out.speakers.length < 100) throw new Error("Too few rows; index left alone");
    // One entry per line keeps the diffs readable.
    const list = a => "[\n" + a.map(x => JSON.stringify(x)).join(",\n") + "\n]";
    fs.writeFileSync(FILE, `{"amps":${list(out.amps)},\n"speakers":${list(out.speakers)}}\n`);
    console.log(`${out.amps.length} amplifiers, ${out.speakers.length} speakers`);
  }).catch(e => { console.error(e.message); process.exit(1); });
}

module.exports = { build };
