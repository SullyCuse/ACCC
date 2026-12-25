#!/usr/bin/env node
// Checks the upgrade advisor's rules (netlify/functions/_lib/upgrade-rules.js) on
// made-up systems. No network or database. Run after editing the rules or the
// grading functions in analyze-summary.js:  node scripts/upgrade-check.js
const assert = require("assert");
const { readSystem, weakLink, shortlist, check, firstChoice } = require("../netlify/functions/_lib/upgrade-rules");
const { brandOf } = require("../netlify/functions/_lib/brands");

const system = (amp, spk, extra = [], mode = "stereo") => readSystem({
  mode, components: [{ type: "amp", name: "My Amp" }, { type: "speakers", name: "My Speakers" }, ...extra],
  specsText: `**My Amp (Integrated Amplifier)**\n- Power Output: ${amp}\n\n**My Speakers (Speakers)**\n${spk.map(l => "- " + l).join("\n")}`
});
const EASY = ["Sensitivity: 86 dB", "Nominal Impedance: 8 Ω"];
const HARD = ["Sensitivity: 88 dB", "Nominal Impedance: 4 Ω"];

// Too little power
let sys = system("30 W into 8 Ω, 40 W into 4 Ω", EASY);
assert.deepStrictEqual([sys.now.peak, sys.now.score, weakLink(sys.now), firstChoice(sys)], [100.8, 8, "sensitivity", "amp"]);
let list = shortlist("amp", sys, "sensitivity", false, brandOf);
assert(list.length > 20 && list.every(x => x.status !== "old" && 86 + 10 * Math.log10(x.watts) >= 103.7));
assert(shortlist("speakers", sys, "sensitivity", false, brandOf).length > 20);

// Full sheets decide: a 3 dB gain passes, less doesn't, nor does more power than the speakers allow
const row = w => ({ specs: { "Power Output": `${w} W into 8 Ω, ${w * 1.5} W into 4 Ω` } });
const graded = (s, link, watts) => check("amp", s, watts.map(w => ({ name: "A" + w, status: "" })), new Map(watts.map(w => ["A" + w, row(w)])), link).map(x => [x.name, x.gain, x.score]);
assert.deepStrictEqual(graded(sys, "sensitivity", [45, 60, 80]), [["A60", 3, 10], ["A80", 4.2, 10]]);
assert.deepStrictEqual(graded(system("30 W into 8 Ω", [...EASY, "Recommended Amplifier Power: 20-70 W"]), "sensitivity", [60, 80]), [["A60", 3, 10]]);

// A 4 Ω speaker on an amplifier with no 4 Ω rating: the new one must be rated for it and no weaker
sys = system("100 W into 8 Ω", HARD);
assert.deepStrictEqual([sys.now.impedance, weakLink(sys.now)], ["Acceptable", "impedance"]);
assert(shortlist("amp", sys, "impedance", false, brandOf).every(x => x.ohm4 && x.watts >= 78));
assert.deepStrictEqual(graded(sys, "impedance", [30, 100]), [["A100", 0, 10]]);

// Very insensitive speakers: change those first
assert.strictEqual(firstChoice(system("30 W into 8 Ω", ["Sensitivity: 80 dB", "Nominal Impedance: 8 Ω"])), "speakers");

// Nothing to fix, missing specs, and systems it doesn't cover
assert.strictEqual(weakLink(system("80 W into 8 Ω, 120 W into 4 Ω", EASY).now), null);
assert.strictEqual(weakLink(system("not published", ["Weight: 5 kg"]).now), null);
assert.strictEqual(system("30 W into 8 Ω", EASY, [], "theater"), null);
assert.strictEqual(system("30 W into 8 Ω", EASY, [{ type: "preamp", name: "P" }]), null);
assert.strictEqual(system("30 W into 8 Ω", EASY, [{ type: "speakers", name: "Second pair" }]), null);
console.log("Upgrade rules OK");
