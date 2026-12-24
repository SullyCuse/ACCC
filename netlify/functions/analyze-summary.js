const https = require("https");
const { logResult } = require("./_lib/log-event");
const { modeLine } = require("./_lib/system-mode");

/* ─── Tonearm/cartridge resonance, computed in code ─────────────
 * Deterministic so every analysis of the same system reports the same
 * figure and grade. Reads the spec blocks produced by analyze-specs
 * ("**Name (Type)**" followed by "- key: value" lines).
 *   F = 159.15 / √(M × C)
 *   M = tonearm effective mass + cartridge weight + 1 g mounting hardware
 *   C = dynamic compliance at 10 Hz (µm/mN = 10⁻⁶ cm/dyne); figures quoted
 *       at 100 Hz are multiplied by 1.7 to estimate the 10 Hz value.
 */
function parseSpecBlocks(specsText) {
  const blocks = [];
  let cur = null;
  for (const raw of String(specsText || "").split("\n")) {
    const line = raw.trim();
    const head = line.match(/^\*\*(.+)\s\(([^()]+)\)\*\*$/);
    if (head) { cur = { name: head[1].trim(), type: head[2].trim().toLowerCase(), specs: [] }; blocks.push(cur); continue; }
    const kv = line.match(/^-\s*([^:]+):\s*(.+)$/);
    if (cur && kv) cur.specs.push([kv[1].trim(), kv[2].trim()]);
  }
  return blocks;
}

function firstNumber(v) {
  const m = String(v).match(/(\d+(?:\.\d+)?)/);
  return m ? parseFloat(m[1]) : null;
}

function findSpec(block, keyRe, skipRe) {
  if (!block) return null;
  const hit = block.specs.find(([k]) => keyRe.test(k) && !(skipRe && skipRe.test(k)));
  return hit ? { key: hit[0], value: hit[1] } : null;
}

function round1(x) { return Math.round(x * 10) / 10; }

function computeResonance(specsText) {
  const blocks = parseSpecBlocks(specsText);
  const cart = blocks.find(b => b.type === "cartridge");
  const arm  = blocks.find(b => b.type === "tonearm");
  const tt   = blocks.find(b => b.type === "turntable");
  const missing = [];

  // Tonearm effective mass: a separate tonearm component wins over the turntable's figure.
  const massSpec = findSpec(arm, /effective\s*mass/i) || findSpec(tt, /effective\s*mass/i);
  const armMass = massSpec ? firstNumber(massSpec.value) : null;
  if (!(armMass > 0)) missing.push("tonearm effective mass");

  // Cartridge weight (grams; ounces converted).
  let cartWeight = null, weightAssumed = false;
  const wSpec = findSpec(cart, /(^|\s|net\s*)(weight|mass)\b/i, /effective|tracking|supported|headshell/i);
  if (wSpec) {
    const n = firstNumber(wSpec.value);
    if (n != null) cartWeight = /\boz\b/i.test(wSpec.value) && !/\bg\b/i.test(wSpec.value) ? n * 28.35 : n;
  }
  if (!(cartWeight > 0 && cartWeight < 40)) { cartWeight = 6; weightAssumed = true; }

  // Dynamic compliance, normalised to 10 Hz.
  const cSpec = findSpec(cart, /dynamic\s*compliance/i) || findSpec(cart, /compliance/i, /static/i);
  let compliance = cSpec ? firstNumber(cSpec.value) : null;
  let converted = false;
  if (compliance > 0 && /100\s*hz/i.test(cSpec.key + " " + cSpec.value)) { compliance = round1(compliance * 1.7); converted = true; }
  if (!(compliance > 0)) missing.push("cartridge dynamic compliance");
  if (!cart) missing.unshift("cartridge");

  if (missing.length) {
    return { ok: false, line: `Not calculated (missing ${[...new Set(missing)].join(", ")} in the specs above)` };
  }

  const total = round1(armMass + cartWeight + 1);
  const hz = round1(159.15 / Math.sqrt(total * compliance));
  const grade = (hz >= 8 && hz <= 12) ? "Good (8–12 Hz)"
              : ((hz >= 7 && hz < 8) || (hz > 12 && hz <= 13)) ? "Borderline (within 1 Hz of 8–12 Hz)"
              : (hz < 8 ? "Poor (below 8 Hz: warp/footfall sensitivity)" : "Poor (above 12 Hz: can colour the bass)");
  const notes = [];
  if (weightAssumed) notes.push("cartridge weight not listed, 6 g assumed");
  if (converted) notes.push(`compliance quoted at 100 Hz: ${round1(compliance / 1.7)} × 1.7 = ${compliance} µm/mN at 10 Hz`);
  const line = `159/√((${armMass} g arm + ${round1(cartWeight)} g cartridge + 1 g screws) × ${compliance} µm/mN) = ${hz.toFixed(1)} Hz — ${grade}` +
               (notes.length ? ` [${notes.join("; ")}]` : "");
  return { ok: true, hz, grade, line };
}

// Fixed topics for the {tag} at the start of each recommendation. Logged to
// analysis_results.issues for the Trends "common problems" count, then removed
// from the text so visitors never see them. Unknown tags count as "other".
const ISSUE_TAGS = ["gain", "impedance", "power", "loading", "resonance", "noise", "cabling", "placement", "other"];

function takeIssueTags(text) {
  const issues = [];
  const clean = text.replace(/^(\s*(?:\**\d+[.)]\**|[-*])\s*)\**\{([a-z /-]{1,20})\}\**\s*/gim, (m, lead, tag) => {
    const t = tag.trim().toLowerCase();
    issues.push(ISSUE_TAGS.includes(t) ? t : "other");
    return lead;
  });
  return { text: clean, issues };
}

// The fixed-format verdict lines at the top of the summary.
function readVerdicts(text) {
  const score = text.match(/OVERALL SCORE:\s*\[?\s*(\d+(?:\.\d+)?)\s*\/\s*10/i);
  const grade = label => {
    const m = text.match(new RegExp(label + ":\\s*\\[?\\s*\\**\\s*(Good|Acceptable|Poor|N\\/A)", "i"));
    return m ? m[1].replace(/^n\/a$/i, "N/A").replace(/^\w/, c => c.toUpperCase()) : null;
  };
  const n = score ? parseFloat(score[1]) : null;
  return { score: n != null && n >= 0 && n <= 10 ? n : null, impedance: grade("IMPEDANCE MATCH"), sensitivity: grade("SENSITIVITY MATCH") };
}

/* ─── Grades computed in code ───────────────────────────────────
 * The model only reports figures on these lines; the grade comes from here.
 * Left to grade them itself, it graded the same figures differently from run
 * to run, and sometimes against its own numbers.
 */

// Home Theater: "{speaker | sensitivity dB | watts}" for the speaker that plays quietest at
// full power. Peak at 1 m: 102 dB or more Good, 96-102 Acceptable, below 96 Poor.
function gradeSensitivity(line) {
  const m = line.match(/\{([^|{}]+)\|[^\d|]*(\d+(?:\.\d+)?)[^|]*\|[^\d|]*(\d+(?:\.\d+)?)[^|]*\}/);
  const db = m && parseFloat(m[2]), watts = m && parseFloat(m[3]);
  if (!m || db < 70 || db > 120 || watts < 1 || watts > 5000) return "N/A";
  const peak = round1(db + 10 * Math.log10(watts));
  return `${peak >= 102 ? "Good" : peak >= 96 ? "Acceptable" : "Poor"} — ${m[1].trim()} is lowest: ${db} dB on ${watts} W peaks at ${peak} dB`;
}

// Speakers on an amplifier: one "{speaker | nominal | minimum | amp | 4 Ω rating | amp minimum}"
// per speaker, "?" for a figure not in the specs. The worst speaker sets the grade.
// Demanding = 4 Ω speaker, or dips to 3.2 Ω or lower (as low as a 4 Ω speaker may dip).
function gradeImpedance(line) {
  const ohms = str => { const n = parseFloat((str.match(/\d+(?:\.\d+)?/) || [])[0]); return n >= 0.5 && n <= 32 ? n : null; };
  const rank = { Good: 0, Acceptable: 1, Poor: 2 };
  const rows = [...line.matchAll(/\{([^{}]+)\}/g)].map(b => b[1].split("|").map(f => f.trim())).filter(f => f.length === 6).map(f => {
    const [name, , , amp, four] = f, nominal = ohms(f[1]), min = ohms(f[2]), ampMin = ohms(f[5]);
    if (nominal == null && min == null) return null;
    const load = nominal == null ? `dips to ${min} Ω` : `${nominal} Ω` + (min != null ? `, dips to ${min} Ω` : "");
    const rated = /^yes|[1-9]/i.test(four) || (ampMin != null && ampMin <= 4);
    const demanding = (nominal != null && nominal <= 4.5) || (min != null && min <= 3.2);
    const [grade, why] =
      nominal != null && ampMin != null && nominal < ampMin ? ["Poor", `is below the ${ampMin} Ω minimum for ${amp}`]
      : min != null && min < 2.5 ? ["Acceptable", "is a very demanding load"]
      : demanding && !rated ? ["Acceptable", `is demanding, and no 4 Ω rating was found for ${amp}`]
      : demanding ? ["Good", `is demanding, but ${amp} is rated for 4 Ω`]
      : ["Good", "is a normal load"];
    return { grade, low: min ?? nominal, text: `${grade} — ${name} (${load}) ${why}` };
  }).filter(Boolean).sort((a, b) => rank[b.grade] - rank[a.grade] || a.low - b.low);
  return rows.length ? rows[0].text : "N/A";
}

function gradeInCode(text, { impedance, sensitivity }) {
  // Now and then the model writes its working around the grade lines, or writes a line again to
  // correct it: keep only the last version of each, and nothing else above the summary.
  const at = text.search(/^\W*COMPATIBILITY SUMMARY/im);
  const head = at < 0 ? text : text.slice(0, at);
  const last = label => ((head.match(new RegExp(`^\\W*${label}:.*$`, "gim")) || []).pop() || "").trim();
  const imp = last("IMPEDANCE MATCH"), sens = last("SENSITIVITY MATCH");
  return `${impedance ? `IMPEDANCE MATCH: ${gradeImpedance(imp)}` : imp}\n${sensitivity ? `SENSITIVITY MATCH: ${gradeSensitivity(sens)}` : sens}\n\n${at < 0 ? "" : text.slice(at).trimStart()}`;
}

/* ─── Overall score, computed in code ───────────────────────────
 * Start at 10 and subtract for each grade: impedance and sensitivity Acceptable −2, Poor −4; phono resonance (computed
 * above) Borderline −1, Poor −3. N/A or missing grades cost nothing.
 * Floor 1. No score when nothing was graded.
 * Returns the score and one breakdown row per graded check, costliest
 * first, for the table under the score cards. `look` points at the
 * recommendation whose {tag} matches the check (issues[i] is the tag of
 * recommendation i+1), or the Phono chain section for resonance.
 */
function computeScore(text, resonance, issues) {
  const reason = label => {
    // Text after the grade on its line: "Acceptable — 86 dB on 50 W" or "Acceptable (86 dB on 50 W)".
    const m = text.match(new RegExp(label + ":[^\\n]*?(?:Good|Acceptable|Poor|N\\/A)([^\\n]*)", "i"));
    if (!m) return "";
    const rest = m[1].replace(/\*+/g, "").replace(/^[\s\]]+/, "");
    return (rest.startsWith("(") ? rest.replace(/^\(/, "").replace(/\)\s*$/, "") : rest.replace(/^[—–:,-]+/, "")).trim();
  };
  const rec = tags => {
    const i = issues.findIndex(t => tags.includes(t));
    return i < 0 ? null : { section: "Issues & recommendations", n: i + 1 };
  };
  const v = readVerdicts(text);
  const rows = [];
  const cost = { Good: 0, Acceptable: 2, Poor: 4 };
  if (v.impedance && v.impedance !== "N/A")
    rows.push({ check: "Impedance match", grade: v.impedance, reason: reason("IMPEDANCE MATCH"), points: -cost[v.impedance], tags: ["impedance"] });
  if (v.sensitivity && v.sensitivity !== "N/A")
    rows.push({ check: "Sensitivity match", grade: v.sensitivity, reason: reason("SENSITIVITY MATCH"), points: -cost[v.sensitivity], tags: ["gain", "power"] });
  if (resonance && resonance.ok) {
    const g = resonance.grade.split(" ")[0];
    rows.push({ check: "Phono resonance", grade: g, reason: `${resonance.hz.toFixed(1)} Hz (target 8–12 Hz)`,
      points: g === "Poor" ? -3 : g === "Borderline" ? -1 : 0, look: { section: "Phono chain" } });
  }
  if (!rows.length) return { score: null, breakdown: [] };
  const breakdown = rows
    .map(({ tags, ...r }) => ({ ...r, look: r.points ? (r.look || rec(tags) || { section: "Issues & recommendations" }) : null }))
    .sort((a, b) => a.points - b.points);
  return { score: Math.max(1, 10 + rows.reduce((sum, r) => sum + r.points, 0)), breakdown };
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return { statusCode: 405, body: "Method not allowed" };
  const headers = { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" };
  try {
    const { mode, components, connections, specsText, run, visit } = JSON.parse(event.body);
    const typeLabels = {
      amp:"Integrated Amplifier",poweramp:"Power Amplifier",avr:"AV Receiver",headamp:"Headphone Amplifier",subwoofer:"Subwoofer",tuner:"Tuner",tv:"TV",computer:"Computer / Tablet / Phone",preamp:"Preamplifier",speakers:"Speakers",dac:"DAC",
      turntable:"Turntable",tonearm:"Tonearm",cartridge:"Cartridge",
      phonopre:"Phono Preamp",streamer:"Streamer",cdplayer:"CD / Blu-ray Player",cassettedeck:"Cassette Deck",recorder:"Recorder",
      cables:"Cables",headphones:"Headphones",other:"Other"
    };
    const componentList = components.map(c=>`- [${typeLabels[c.type]||c.type}] ${c.name}`).join("\n");
    const connectionList = connections && connections.length > 0
      ? connections.map(c=>`- ${c.fromName} → ${c.toName} via ${c.type}`).join("\n")
      : "Not specified";
    const hasPhono = components.some(c=>["cartridge","phonopre","turntable","tonearm"].includes(c.type));
    const hasPowerAmp = components.some(c=>c.type==="poweramp");
    const resonance = hasPhono ? computeResonance(specsText) : null;

    const theater = mode === "theater";
    const theaterRule = theater ? ` For SENSITIVITY MATCH do not grade; it is calculated from your figures. For every speaker (not subwoofers), peak level = sensitivity in dB + 10 × log10(watts per channel of the amplifier driving it, 8 Ω, 2 channels driven). Report the speaker with the lowest peak level. Differences in sensitivity between speakers are not an issue; the receiver's level setup corrects them.` : "";
    // With no speaker on an amplifier (headphones, line-level gear) the model still grades impedance.
    const speakerLoad = components.some(c => c.type === "speakers") && components.some(c => ["amp", "poweramp", "avr"].includes(c.type));
    const impedanceRule = speakerLoad ? ` For IMPEDANCE MATCH do not grade; it is calculated from the figures you report for every speaker driven by an amplifier (not subwoofers or powered speakers). Copy figures from the specs and write ? for any that is not there. Dynamic, IHF, peak and short-term power never count as a 4 Ω rating. A speaker is demanding only if it is 4 Ω nominal or dips to 3.2 Ω or lower: if one is, and its amplifier has no 4 Ω rating, cover that in a recommendation tagged {impedance}; otherwise do not raise speaker impedance as a problem.` : "";
    const prompt = `Hi-fi compatibility expert. Use ONLY the exact specs below — never substitute values.

SPECS:
${specsText || componentList}

Connections: ${connectionList}${modeLine(mode, components)}

Work out every number before writing; the summary must use exactly the same values as the sections below it. When comparing figures, lower THD, IMD and noise are better and higher SNR is better. Check which way each figure points before calling a setting better, and if a setting you recommend is worse on a figure, say so as a trade-off.${hasPhono ? ` The phono resonance has already been calculated: copy the Resonance line below exactly and use only that figure and grade wherever resonance is mentioned.` : ""}${hasPowerAmp ? ` A Power Amplifier has no volume control. Follow the connections into it: if nothing before it sets the level (a preamplifier, an integrated amp or AV receiver pre-out, or a DAC or streamer with a variable output), say so as an issue with the {gain} tag.` : ""}${impedanceRule}${theaterRule}${/current[^\n:]*setting\s*:/i.test(specsText || "") ? ` Lines starting "Current … setting" are what the user has set now: for each, say in Issues & recommendations whether it matches your recommendation and, if not, what to change it to.` : ""}

Output EXACTLY (do not give an overall score; it is calculated separately):

IMPEDANCE MATCH: ${speakerLoad ? "{[speaker name] | [nominal Ω] | [minimum Ω] | [amplifier driving it] | [its continuous watts into 4 Ω, or yes if the specs only say 4 Ω speakers are supported] | [lowest speaker Ω its maker allows]}, one per speaker on this same line, or N/A if no amplifier drives a speaker" : "[Good/Acceptable/Poor or N/A] — [reason in under 12 words, with the key figures]"}
SENSITIVITY MATCH: ${theater ? "{[speaker name] | [its sensitivity, number only] | [watts per channel, number only]}, or N/A if there are no speakers" : "[Good/Acceptable/Poor or N/A] — [reason in under 12 words, with the key figures]"}

COMPATIBILITY SUMMARY
[2 sentences: verdict with key numbers]${hasPhono ? `

PHONO CHAIN
- Cartridge: [type, output voltage from specs]
- Resonance: ${resonance.line}
- Recommended gain: [dB]
- Recommended loading: [Ω]` : ""}

ISSUES & RECOMMENDATIONS
1. {tag} [recommendation with exact setting]
2. {tag} [recommendation]
3. {tag} [recommendation]

Keep each recommendation to 1–2 sentences with the exact setting and key figure. Start each one with exactly one tag in braces naming its main topic, chosen from: ${ISSUE_TAGS.map(t => "{" + t + "}").join(" ")}.`;

    const body = JSON.stringify({
      model: "claude-sonnet-5-5",
      max_tokens: 4000,
      output_config: { effort: "low" },
      fallbacks: "default",
      messages: [{ role: "user", content: prompt }],
    });

    const raw = await new Promise((resolve, reject) => {
      const req = https.request({
        hostname: "api.anthropic.com",
        path: "/v1/messages",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": process.env.ANTHROPIC_API_KEY,
          "anthropic-version": "2023-06-01",
          "anthropic-beta": "server-side-fallback-2026-07-01",
          "Content-Length": Buffer.byteLength(body),
        },
      }, res => { let d=""; res.setEncoding("utf8"); res.on("data",c=>d+=c); res.on("end",()=>resolve(d)); });
      req.on("error", reject);
      req.write(body);
      req.end();
    });

    const parsed = JSON.parse(raw);
    if (parsed.error) throw new Error(parsed.error.message);
    if (parsed.stop_reason === "refusal") throw new Error("The AI declined to summarize this system. Please try again.");
    const rawText = (parsed.content || []).filter(b => b.type === "text").map(b => b.text).join("");
    // truncated: thinking + text hit max_tokens, so the page can say the section was cut off
    const truncated = parsed.stop_reason === "max_tokens";
    const graded = theater || speakerLoad ? gradeInCode(rawText, { impedance: speakerLoad, sensitivity: theater }) : rawText;
    const tagged = takeIssueTags(graded.replace(/^.*OVERALL SCORE:.*\n?/im, ""));
    const issues = tagged.issues;
    const { score, breakdown } = computeScore(tagged.text, resonance, issues);
    // The page reads the score from this line, as it did when the model wrote it.
    const text = (score != null ? `OVERALL SCORE: ${score}/10\n` : "") + tagged.text;
    // Only the first summary of an analysis carries `run` (re-analyze runs don't), so one row per analysis.
    if (run) await logResult({ run, visit, truncated, issues, resonance: resonance && resonance.ok ? resonance.grade.split(" ")[0] : null,
      resonanceHz: resonance && resonance.ok ? Math.round(resonance.hz * 10) / 10 : null, ...readVerdicts(text) });
    return { statusCode: 200, headers, body: JSON.stringify({ text, truncated, breakdown }) };
  } catch (e) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: e.message }) };
  }
};

exports.computeResonance = computeResonance; // exported for local testing
exports.takeIssueTags = takeIssueTags;
exports.readVerdicts = readVerdicts;
exports.gradeInCode = gradeInCode;
