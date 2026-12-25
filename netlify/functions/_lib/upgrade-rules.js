// The upgrade advisor's decisions, all made in code: is there a weak link between
// the amplifier and the speakers, and which database models would fix it. Models are
// graded by the same functions that grade an analysis, so the score shown for a
// swap is the score the analyzer would give it.
const { gradeImpedance, gradeStereoSensitivity, parseSpecBlocks, computeResonance, computeScore, readablePower } = require("../analyze-summary");
const { parseAmp, parseSpeaker } = require("./parse-specs");
const INDEX = require("./upgrade-index.json");

const GOOD_PEAK = 102; // dB at 1 m, the "Good" limit in sensitivityGrade()
const MIN_GAIN = 3;    // dB; less than this isn't a noticeable upgrade
const MAX_LOSS = -1;   // dB; a new amplifier for a hard load mustn't be a weaker one
const POOL = 60;       // models handed to the AI at most

const AMP = "Integrated Amplifier", SPK = "Speakers";
const block = (name, type, specs) => `**${name} (${type})**\n` + specs.map(([k, v]) => `- ${k}: ${String(v).replace(/\s*\n\s*/g, "; ")}`).join("\n");
const round1 = x => Math.round(x * 10) / 10;
const word = line => (String(line || "").match(/^(Good|Acceptable|Poor)/) || [])[1] || null;
const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

const speakerOf = b => parseSpeaker(Object.fromEntries(b.specs)) || {};
function ampOf(b) {
  const p = parseAmp(Object.fromEntries(b.specs.map(readablePower))) || {};
  return p.power8 || (p.power4 ? p.power4 / 2 : null);
}

// Grades for one amplifier with one speaker; blocks are { name, specs: [[key, value]] }.
function gradePair(amp, spk, resonance) {
  const text = block(amp.name, AMP, amp.specs) + "\n\n" + block(spk.name, SPK, spk.specs);
  const impedance = gradeImpedance(text, []), sensitivity = gradeStereoSensitivity(text, []);
  const db = speakerOf(spk).sensitivity, watts = ampOf(amp);
  const { score } = computeScore(`IMPEDANCE MATCH: ${impedance}\nSENSITIVITY MATCH: ${sensitivity}`, resonance, []);
  return { impedance: word(impedance), impedanceLine: impedance, sensitivity: word(sensitivity), score,
    peak: db && watts ? round1(db + 10 * Math.log10(watts)) : null };
}

// The system's one amplifier and one pair of speakers, or null when the advisor doesn't cover it.
function readSystem({ mode, components, specsText }) {
  if (mode === "theater" || !Array.isArray(components)) return null;
  const amps = components.filter(c => c.type === "amp"), speakers = components.filter(c => c.type === "speakers");
  if (amps.length !== 1 || speakers.length !== 1 || components.some(c => ["poweramp", "avr", "preamp"].includes(c.type))) return null;
  const blocks = parseSpecBlocks(specsText);
  const find = (c, type) => blocks.find(b => b.type === type && same(b.name, c.name)) || blocks.find(b => b.type === type);
  const amp = find(amps[0], "integrated amplifier"), spk = find(speakers[0], "speakers");
  if (!amp || !spk) return null;
  const resonance = blocks.some(b => b.type === "cartridge" || b.type === "tonearm") ? computeResonance(specsText) : null;
  return { amp, spk, resonance, now: gradePair(amp, spk, resonance) };
}

// "sensitivity" or "impedance" (whichever costs more), or null when nothing needs fixing.
function weakLink(now) {
  const cost = { Acceptable: 2, Poor: 4 };
  const s = cost[now.sensitivity] || 0, i = cost[now.impedance] || 0;
  return s || i ? (s >= i ? "sensitivity" : "impedance") : null;
}

// One from each brand in turn, so the list spans makers and prices.
function spread(list, brandOf, n) {
  const byBrand = new Map();
  for (const x of list) {
    const b = brandOf(x.name);
    byBrand.set(b, [...(byBrand.get(b) || []), x]);
  }
  const out = [];
  for (let i = 0; out.length < n && [...byBrand.values()].some(l => l[i]); i++)
    for (const l of byBrand.values()) if (l[i] && out.length < n) out.push(l[i]);
  return out;
}

// Index entries likely to pass, best first. check() then grades their full spec sheets.
function shortlist(kind, sys, link, includeOld, brandOf) {
  const current = sys[kind === "amp" ? "amp" : "spk"].name;
  const usable = INDEX[kind === "amp" ? "amps" : "speakers"].filter(x => (includeOld || x.status !== "old") && !same(x.name, current));
  const spk = speakerOf(sys.spk), watts = ampOf(sys.amp);
  // The peak level a replacement has to reach.
  const goal = sys.now.peak == null ? GOOD_PEAK
    : Math.max(GOOD_PEAK, sys.now.peak + (link === "sensitivity" ? MIN_GAIN : kind === "amp" ? MAX_LOSS : -Infinity));
  let fits, target;
  if (kind === "amp") {
    // Aim for about twice the power that is just enough, without jumping to a giant amplifier.
    if (!spk.sensitivity) return [];
    const need = 10 ** ((goal - 0.05 - spk.sensitivity) / 10);
    const demanding = spk.nominal <= 4.5 || (spk.minimum != null && spk.minimum <= 3.2);
    fits = usable.filter(x => x.watts >= need && (!demanding || x.ohm4) && !(spk.recMax && x.watts > spk.recMax));
    target = x => Math.abs(Math.log(x.watts / Math.max(need * 2, 50)));
  } else {
    if (!watts) return [];
    const need = goal - 0.05 - 10 * Math.log10(watts);
    fits = usable.filter(x => x.db >= need);
    target = x => Math.abs(x.db - Math.max(need + 1.5, 87));
  }
  fits.sort((a, b) => (b.status === "current") - (a.status === "current") || target(a) - target(b) || a.name.localeCompare(b.name));
  return spread(fits, brandOf, POOL);
}

// Grades each shortlisted model from its full sheet and keeps those that really fix the system.
function check(kind, sys, list, rows, link) {
  const out = [];
  for (const x of list) {
    const row = rows.get(x.name);
    if (!row) continue;
    const b = { name: x.name, specs: Object.entries(row.specs || {}).map(([k, v]) => [k, String(v == null ? "" : v)]) };
    const [amp, spk] = kind === "amp" ? [b, sys.spk] : [sys.amp, b];
    const g = gradePair(amp, spk, sys.resonance);
    if (g.impedance !== "Good" || g.sensitivity !== "Good") continue;
    const recMax = speakerOf(spk).recMax;
    if (recMax && ampOf(amp) > recMax) continue;
    const gain = g.peak != null && sys.now.peak != null ? round1(g.peak - sys.now.peak) : null;
    if (link === "sensitivity" && !(gain >= MIN_GAIN)) continue;
    if (link === "impedance" && kind === "amp" && gain != null && gain < MAX_LOSS) continue;
    out.push({ name: x.name, status: x.status, specs: b.specs, peak: g.peak, gain, score: g.score });
  }
  return out;
}

// Which change to show first. The amplifier, unless the speakers would need a very powerful one.
function firstChoice(sys) {
  const s = speakerOf(sys.spk).sensitivity;
  return s && 10 ** ((GOOD_PEAK - s) / 10) > 120 ? "speakers" : "amp";
}

module.exports = { readSystem, weakLink, shortlist, check, firstChoice, gradePair, ampOf, speakerOf };
