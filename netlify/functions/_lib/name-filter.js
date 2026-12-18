// PostgREST filter for one search word, shared by spec-search and component-lookup.
// Model numbers are written with and without separators ("RB1582" vs "RB-1582",
// "A10" vs "A-10"), so the word is cut into letter and digit runs and each gap
// may hold one separator or none: "RB1582" and "RB-1582" both become
// RB[^a-z0-9]?1582, matched case-insensitively anywhere in the name.
// Mark numbers match in any spelling: "MkII", "Mk II", "MK2", "Mark 2" and
// "Mk.II" all find one another (joinMarks makes "Mk II" a single word first).
// Returns null for a word with no letters or digits.
const ROMAN = ["", "i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix"];
const NUM = "(ix|iv|v?i{1,3}|v|[1-9])(?![a-z0-9])";
const MARK = new RegExp(`(?<![a-z])m(?:ar)?k[^a-z0-9]?${NUM}`, "i");

const runs = s => s.split(/[^a-z0-9]+|(?<=[a-z])(?=[0-9])|(?<=[0-9])(?=[a-z])/i).filter(Boolean);
const SEP = "[^a-z0-9]?";

// "Rotel RB1582 Mk II" -> "Rotel RB1582 MkII", so the mark is one search word.
function joinMarks(q) {
  return q.replace(new RegExp(`(?<![a-z])(m(?:ar)?k)\\.?[\\s-]+(?=${NUM})`, "gi"), "$1");
}

function nameFilter(word) {
  let pattern;
  const m = word.match(MARK);
  if (m) {
    const n = /\d/.test(m[1]) ? +m[1] : ROMAN.indexOf(m[1].toLowerCase());
    const before = runs(word.slice(0, m.index)), after = runs(word.slice(m.index + m[0].length));
    // The mark must end there: Mk I is not Mk II, and Mk1 is not Mk10.
    const mark = `m(ar)?k${SEP}(${ROMAN[n]}|${n})` + (after.length ? "" : "([^a-z0-9]|$)");
    pattern = [...before, mark, ...after].join(SEP);
  } else {
    const parts = runs(word);
    if (!parts.length) return null;
    pattern = parts.join(SEP);
  }
  // Quoted, since the pattern can hold parentheses, which PostgREST's and=() would read as syntax.
  return `name.imatch.${encodeURIComponent(`"${pattern}"`)}`;
}

module.exports = { nameFilter, joinMarks };
