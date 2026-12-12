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

module.exports = { MULTI_WORD_BRANDS, brandOf };
