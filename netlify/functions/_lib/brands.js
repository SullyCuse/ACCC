// There is no brand column in component_specs: the manufacturer is the first
// word of the name, except these multi-word brands. Add to this list when
// loading a brand whose name has a space in it. Used by spec-search.js (the
// /specs manufacturer dropdown) and scripts/build-brands.js (/specs/brands/).
const MULTI_WORD_BRANDS = ["Acoustic Research", "Advance Paris", "Audio by Van Alstine", "Audio Research", "Audio Technica", "Boston Acoustics", "Bowers & Wilkins", "Cambridge Audio", "Douk Audio",
  "Fosi Audio", "JDS Labs", "Monitor Audio", "Musical Fidelity", "Polk Audio", "PS Audio", "Q Acoustics", "Silent Angel", "Sonus Faber", "Unison Research"];

function brandOf(name) {
  const n = String(name || "").trim();
  const multi = MULTI_WORD_BRANDS.find(b => n.toLowerCase().startsWith(b.toLowerCase() + " "));
  return multi || n.split(/\s+/)[0];
}

// ELAC rows are named by model code alone ("ELAC S10.2"), while ELAC's own pages
// lead with the series ("Debut 2.0 Subwoofer S10.2"). Drops the series words when
// a model code is left to search for; otherwise returns the name unchanged.
const ELAC_SERIES = /(?<![a-z])(?:debut(?:\s+(?:reference|connex))?|uni-?fi(?:\s+reference)?|vela|navis|carina|solano|varro|muro|vertex(?:\s+i{1,3})?|line\s+3000|ws\s+line|designer\s+series|concentro(?=.*(?:c[bcf]s|s|m)\s?-?[58]0\d)|elegant(?!\s+bs\s?-?312\.2))(?![a-z])(?:\s+[23]\.0(?!\d))?/gi;
function dropElacSeries(name) {
  if (!/^\s*elac(?![a-z])/i.test(name)) return name;
  const rest = name.replace(ELAC_SERIES, " ");
  if (rest === name) return name;
  const short = rest.replace(/(?<![a-z])(?:subwoofer|speakers?)(?![a-z])/gi, " ").replace(/\s+/g, " ").trim();
  return /\d/.test(short) ? short : name;
}

module.exports = { MULTI_WORD_BRANDS, brandOf, dropElacSeries };
