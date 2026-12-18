// PostgREST filter for one search word, shared by spec-search and component-lookup.
// Model numbers are written with and without separators ("RB1582" vs "RB-1582",
// "A10" vs "A-10"), so the word is cut into letter and digit runs and each gap
// may hold one separator or none: "RB1582" and "RB-1582" both become
// RB[^a-z0-9]?1582, matched case-insensitively anywhere in the name.
// Returns null for a word with no letters or digits.
function nameFilter(word) {
  const parts = word.split(/[^a-z0-9]+|(?<=[a-z])(?=[0-9])|(?<=[0-9])(?=[a-z])/i).filter(Boolean);
  return parts.length ? `name.imatch.${encodeURIComponent(parts.join("[^a-z0-9]?"))}` : null;
}

module.exports = { nameFilter };
