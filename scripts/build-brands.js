#!/usr/bin/env node
// Regenerates specs/brands/index.html, the static manufacturer index of the
// specs database, from component_specs. Run Tue/Thu/Sat by .github/workflows/brands.yml.
//
//   SUPABASE_URL=... SUPABASE_ANON_KEY=... node scripts/build-brands.js
//
// Brands come from brandOf() in netlify/functions/_lib/brands.js, the same rule
// the /specs manufacturer dropdown uses, so every link here opens a list there.

const fs = require("fs");
const path = require("path");
const { brandOf } = require("../netlify/functions/_lib/brands");

const PAGE_FILE = path.join(__dirname, "..", "specs", "brands", "index.html");
const SITEMAP = path.join(__dirname, "..", "sitemap.xml");
const PAGE = 1000;// the Data API returns at most 1000 rows per request

// Same order and wording as the category select on /specs.
const CATEGORIES = {
  amplifier: "Amplifiers & receivers", speaker: "Speakers", subwoofer: "Subwoofers", dac: "DACs",
  streamer: "Streamers", headphone: "Headphones", turntable: "Turntables", tonearm: "Tonearms",
  cartridge: "Cartridges", "phono-stage": "Phono stages", "cd-player": "CD players", tuner: "Tuners",
  "cassette-deck": "Cassette decks", recorder: "Recorders", equalizer: "Equalizers", power: "Power",
  network: "Network", clock: "Clocks", computer: "Computers, tablets & phones"
};
const CAT_ORDER = Object.keys(CATEGORIES);

const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fmt = n => Number(n).toLocaleString("en-US");
const byName = (a, b) => a.localeCompare(b, "en", { sensitivity: "base" });

async function fetchRows() {
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_ANON_KEY;
  if (!url || !key) throw new Error("Set SUPABASE_URL and SUPABASE_ANON_KEY");
  const rows = [];
  for (let offset = 0; ; offset += PAGE) {
    const res = await fetch(`${url}/rest/v1/component_specs?select=name,category&order=name&limit=${PAGE}&offset=${offset}`,
      { headers: { apikey: key, Authorization: `Bearer ${key}` } });
    if (!res.ok) throw new Error(`component_specs failed: HTTP ${res.status} ${await res.text()}`);
    const page = await res.json();
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

function render(rows) {
  const brands = {}, cats = {};
  for (const r of rows) {
    const b = brandOf(r.name);
    const e = brands[b] || (brands[b] = { count: 0, cats: {} });
    e.count++;
    if (r.category) {
      e.cats[r.category] = (e.cats[r.category] || 0) + 1;
      const c = cats[r.category] || (cats[r.category] = { count: 0, brands: new Set() });
      c.count++;
      c.brands.add(b);
    }
  }
  const names = Object.keys(brands).sort(byName);
  const catLabel = c => CATEGORIES[c] || c;
  const catSort = (a, b) => (CAT_ORDER.indexOf(a) + 1 || 99) - (CAT_ORDER.indexOf(b) + 1 || 99);
  const out = [];

  out.push(`    <div class="stat-grid">
      <div class="stat"><div class="stat-num">${fmt(rows.length)}</div><div class="stat-label">models with reported specs</div></div>
      <div class="stat"><div class="stat-num">${fmt(names.length)}</div><div class="stat-label">manufacturers</div></div>
      <div class="stat"><div class="stat-num">${fmt(Object.keys(cats).length)}</div><div class="stat-label">component types</div></div>
    </div>`);

  const letters = {};
  for (const n of names) {
    const l = /^[a-z]/i.test(n) ? n[0].toUpperCase() : "#";
    (letters[l] = letters[l] || []).push(n);
  }
  const keys = Object.keys(letters).sort();
  const id = l => l === "#" ? "brands-0-9" : `brands-${l.toLowerCase()}`;

  out.push(`    <h2>Manufacturers A&ndash;Z</h2>
    <p>The number of models is how many we have specs for, not the brand&rsquo;s full catalog. Brands with long histories, such as Technics, Pioneer and Kenwood, include many vintage models.</p>
    <nav class="az" aria-label="Jump to letter">${keys.map(l => `<a href="#${id(l)}">${esc(l)}</a>`).join("")}</nav>`);

  for (const l of keys) {
    out.push(`    <h3 id="${id(l)}">${esc(l)}</h3>
    <table class="spec-table brand-table">
      <thead><tr><th>Manufacturer</th><th class="num">Models</th><th>Component types</th></tr></thead>
      <tbody>
${letters[l].map(n => {
  const e = brands[n];
  const types = Object.keys(e.cats).sort(catSort).map(c => `${esc(catLabel(c))} (${fmt(e.cats[c])})`).join(", ");
  return `        <tr><td><a href="/specs?brand=${encodeURIComponent(n)}">${esc(n)}</a></td><td class="num">${fmt(e.count)}</td><td>${types}</td></tr>`;
}).join("\n")}
      </tbody>
    </table>`);
  }

  out.push(`    <h2>By Component Type</h2>
    <table class="spec-table">
      <thead><tr><th>Component type</th><th class="num">Models</th><th class="num">Manufacturers</th></tr></thead>
      <tbody>
${Object.keys(cats).sort(catSort).map(c => `        <tr><td>${esc(catLabel(c))}</td><td class="num">${fmt(cats[c].count)}</td><td class="num">${fmt(cats[c].brands.size)}</td></tr>`).join("\n")}
      </tbody>
    </table>`);

  return out.join("\n\n");
}

function replaceBetween(html, tag, content) {
  const re = new RegExp(`(<!-- ${tag} -->)[\\s\\S]*?(<!-- /${tag} -->)`);
  if (!re.test(html)) throw new Error(`Marker ${tag} missing from ${PAGE_FILE}`);
  return html.replace(re, `$1${content}$2`);
}

(async () => {
  const rows = await fetchRows();
  if (rows.length < 1000) throw new Error(`Only ${rows.length} rows returned; not overwriting the page`);
  const old = fs.readFileSync(PAGE_FILE, "utf8");
  let html = replaceBetween(old, "BRANDS:START", `\n${render(rows)}\n`);
  // Leave the date alone when the list is unchanged, so a quiet week makes no commit.
  if (html === old) return console.log("No change to the manufacturer index.");
  html = replaceBetween(html, "BRANDS:UPDATED", `Updated ${new Date().toLocaleString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" })}`);
  fs.writeFileSync(PAGE_FILE, html);
  // Bump the page's sitemap lastmod so crawlers know to come back.
  const sitemap = fs.readFileSync(SITEMAP, "utf8");
  const entry = /(<loc>https:\/\/audiochainhifi\.com\/specs\/brands\/<\/loc>\s*<lastmod>)[^<]*(<\/lastmod>)/;
  if (!entry.test(sitemap)) throw new Error("/specs/brands/ entry missing from sitemap.xml");
  fs.writeFileSync(SITEMAP, sitemap.replace(entry, `$1${new Date().toISOString().slice(0, 10)}$2`));
  console.log(`Manufacturer index regenerated: ${rows.length} models`);
})().catch(err => { console.error(err.message); process.exit(1); });
