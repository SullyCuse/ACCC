const https = require("https");
const { logResult } = require("./_lib/log-event");
const { modeLine, HEADROOM_RULE } = require("./_lib/system-mode");
const { parseAmp, parseSpeaker } = require("./_lib/parse-specs");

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

/* ─── Home Theater sensitivity grade, computed in code ──────────
 * The model names the speaker that plays quietest at full power as
 * "{name | sensitivity dB | watts}"; this turns it into the grade line.
 * Left to grade it itself, the model contradicted its own figures in 2 of
 * 12 runs. Peak at 1 m: 102 dB or more Good, 96-102 Acceptable, below 96 Poor.
 */
function gradeTheaterSensitivity(text) {
  // Now and then the model writes its working around the grade lines, or writes a line again to
  // correct it: keep only the last version of each, and nothing else above the summary.
  const at = text.search(/^\W*COMPATIBILITY SUMMARY/im);
  const head = at < 0 ? text : text.slice(0, at);
  const last = label => ((head.match(new RegExp(`^\\W*${label}:.*$`, "gim")) || []).pop() || "").trim();
  const line = last("SENSITIVITY MATCH");
  const m = line.match(/\{([^|{}]+)\|[^\d|]*(\d+(?:\.\d+)?)[^|]*\|[^\d|]*(\d+(?:\.\d+)?)[^|]*\}/);
  const db = m && parseFloat(m[2]), watts = m && parseFloat(m[3]);
  let grade = "N/A";
  if (m && db >= 70 && db <= 120 && watts >= 1 && watts <= 5000) {
    grade = sensitivityGrade(m[1].trim(), db, watts).line;
  }
  return `${last("IMPEDANCE MATCH")}\nSENSITIVITY MATCH: ${grade}\n\n${at < 0 ? "" : text.slice(at).trimStart()}`;
}

/* ─── Speaker impedance grade, computed in code ─────────────────
 * Read from the spec blocks, not asked of the model: it graded the same
 * figures differently from run to run, and changing its impedance
 * instructions also moved its sensitivity grades. The worst speaker sets
 * the grade. Demanding = 4 Ω speaker, or dips to 3.2 Ω or lower (as low as
 * a 4 Ω speaker may dip).
 * Returns null with no speaker and amplifier; the model's grade then stands.
 */
function ampLoad(specs) {
  let rated = !!(parseAmp(Object.fromEntries(specs)) || {}).power4, min = null;
  for (const [k, v] of specs) {
    const row = `${k} ${v}`;
    if (/ihf|dynamic|\bpeak|short[- ]term|headphone/i.test(row)) continue;
    if (/(?<![\d.])4\s*(?:Ω|ohms?)/i.test(row) && /\d\s*W/i.test(v)) rated = true;
    if (/(?:load|speaker|terminating) impedance/i.test(k)) {
      const ohms = (v.match(/\d+(?:\.\d+)?/g) || []).map(Number).filter(n => n >= 1 && n <= 16);
      const low = ohms.length ? Math.min(...ohms) : null;
      if (low != null && low <= 4) rated = true;
      // "8 Ω" alone is the load it was measured at; only a stated minimum or a range is a limit.
      if (low != null && (/\bmin/i.test(row) || /\d\s*(?:Ω|ohms?)?\s*(?:-|–|—|~|to)\s*\d|or (?:more|higher|above)/i.test(v))) min = min == null ? low : Math.min(min, low);
    }
  }
  return { rated, min };
}

// Power figures the parser can't read as written: "300Wx2 @4Ω", and "50 into 8 Ω" under a
// key that holds the unit, "power output (W/ch)", as AI lookups often write it.
function readablePower([k, v]) {
  if (/\(\s*W/i.test(k) && !/\d\s*(?:W|watts?)\b/i.test(v)) {
    const into = /(\d+(?:\.\d+)?)(?=\s*(?:\/\s*ch|per channel)?\s*(?:into|@|at)\s*\d)/gi;
    v = into.test(v) ? v.replace(into, "$1 W") : v.replace(/^(\D*\d+(?:\.\d+)?)(?![\d.]|\s*(?:Ω|ohm|%|[x×]))/i, "$1 W");
  }
  return [k, v.replace(/(\d\s*W)(?=[x×*]\s*\d)/gi, "$1 ")];
}

// Every speaker with the amplifier(s) driving it, or null with no speaker or no amplifier.
function speakerPairs(specsText, connections) {
  const blocks = parseSpecBlocks(specsText);
  const speakers = blocks.filter(b => b.type === "speakers");
  const amps = blocks.filter(b => ["integrated amplifier", "power amplifier", "av receiver"].includes(b.type))
    .map(b => ({ ...b, specs: b.specs.map(readablePower) }));
  if (!speakers.length || !amps.length) return null;
  const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
  const wired = (amp, spk) => (connections || []).some(c => (same(c.fromName, amp.name) && same(c.toName, spk.name)) || (same(c.fromName, spk.name) && same(c.toName, amp.name)));
  return speakers.flatMap(spk => {
    // Wired through a switcher or not wired at all: check it against every amplifier.
    const own = amps.filter(a => wired(a, spk));
    return (own.length ? own : amps).map(amp => ({ spk, amp }));
  });
}

function gradeImpedance(specsText, connections) {
  const pairs = speakerPairs(specsText, connections);
  if (!pairs) return null;
  const rank = { Good: 0, Acceptable: 1, Poor: 2 };
  const rows = [];
  for (const { spk, amp } of pairs) {
    const { nominal, minimum: dip } = parseSpeaker(Object.fromEntries(spk.specs)) || {};
    if (nominal == null && dip == null) continue;
    const load = [nominal != null && `${nominal} Ω`, dip != null && `dips to ${dip} Ω`].filter(Boolean).join(", ");
    const demanding = (nominal != null && nominal <= 4.5) || (dip != null && dip <= 3.2);
    const { rated, min } = ampLoad(amp.specs);
    const [grade, why] =
      nominal != null && min != null && nominal < min ? ["Poor", `is below the ${min} Ω minimum for ${amp.name}`]
      : dip != null && dip < 2.5 ? ["Acceptable", "is a very demanding load"]
      : demanding && !rated ? ["Acceptable", `is demanding, and no 4 Ω rating was found for ${amp.name}`]
      : demanding ? ["Good", `is demanding, but ${amp.name} is rated for 4 Ω`]
      : ["Good", "is a normal load"];
    rows.push({ grade, low: dip ?? nominal, line: `${grade} — ${spk.name} (${load}) ${why}` });
  }
  rows.sort((a, b) => rank[b.grade] - rank[a.grade] || a.low - b.low);
  return rows.length ? rows[0].line : "N/A";
}

/* ─── 2-Channel sensitivity grade, computed in code ─────────────
 * Same limits as Home Theater, but the figures come from the spec blocks and
 * the prompt is left alone (see the impedance note above). The speaker with
 * the lowest peak level sets the grade. Sensitivity is mostly quoted at
 * 2.83 V, so it goes with the 8 Ω power; half of a 4 Ω figure stands in.
 */
function sensitivityGrade(name, db, watts) {
  const peak = round1(db + 10 * Math.log10(watts));
  return { peak, line: `${peak >= 102 ? "Good" : peak >= 96 ? "Acceptable" : "Poor"} — ${name} is lowest: ${db} dB on ${watts} W peaks at ${peak} dB` };
}

function gradeStereoSensitivity(specsText, connections) {
  const pairs = speakerPairs(specsText, connections);
  if (!pairs) return null;
  const rows = [];
  for (const { spk, amp } of pairs) {
    const db = (parseSpeaker(Object.fromEntries(spk.specs)) || {}).sensitivity;
    const p = parseAmp(Object.fromEntries(amp.specs)) || {};
    const watts = p.power8 || (p.power4 ? round1(p.power4 / 2) : null);
    if (db != null && watts) rows.push(sensitivityGrade(spk.name, db, watts));
  }
  rows.sort((a, b) => a.peak - b.peak);
  return rows.length ? rows[0].line : "N/A";
}

/* ─── Low vs High Gain, compared in code ────────────────────────
 * Some preamps and headphone amps (mostly Schiit) list SNR and THD for each
 * gain setting, and often one is quieter while the other has less distortion.
 * The model kept calling Low Gain "better on every figure" while quoting one
 * where it is worse, so it copies these sentences instead. One per component
 * and mode ("All Tube", "Solid State"). THD is skipped when the two figures
 * were measured into different loads.
 */
function compareGain(specsText) {
  const lines = [];
  for (const b of parseSpecBlocks(specsText)) {
    const modes = new Map();
    for (const [k, v] of b.specs) {
      const gain = k.match(/\b(low|high) gain\b/i), fig = k.match(/\b(SNR|THD)(\+N)?/);
      const num = v.match(/(\d+(?:\.\d+)?)\s*(dB|%)/i);
      if (!gain || !fig || !num) continue;
      const mode = k.replace(/\b(low|high) gain\b(\s*\([^)]*\))?/i, "").replace(fig[0], "").replace(/[—,()]/g, " ").replace(/\s+/g, " ").trim();
      if (!modes.has(mode)) modes.set(mode, {});
      const sign = /^\s*(>|greater)/i.test(v) ? ">" : /^\s*(<|less)/i.test(v) ? "<" : "";
      const unit = num[2] === "%" ? "%" : " dB";
      modes.get(mode)[fig[1] + gain[1].toLowerCase()] = {
        n: parseFloat(num[1]), label: fig[0], text: sign + num[1] + unit, load: (v.match(/(\d+)\s*(?:ohms?|Ω)/i) || [])[1]
      };
    }
    for (const [mode, m] of modes) {
      const wins = { Low: [], High: [] };
      const add = (lo, hi, lowWins, what) => {
        if (!lo || !hi || lo.n === hi.n) return;
        const [a, z] = lowWins ? [lo, hi] : [hi, lo];
        wins[lowWins ? "Low" : "High"].push(`${what} (${a.label} ${a.text} vs ${z.text})`);
      };
      const { SNRlow, SNRhigh, THDlow, THDhigh } = m;
      if (SNRlow && SNRhigh) add(SNRlow, SNRhigh, SNRlow.n > SNRhigh.n, "is quieter");
      if (THDlow && THDhigh && THDlow.load === THDhigh.load) add(THDlow, THDhigh, THDlow.n < THDhigh.n, "has lower distortion");
      const parts = ["Low", "High"].filter(g => wins[g].length).map(g => `${g} Gain ${wins[g].join(" and ")}`);
      if (parts.length) lines.push(`- ${b.name}: "${!mode ? "" : /^\d+ ?Ω$/.test(mode) ? `Into ${mode}, ` : `In ${mode} mode, `}${parts.join(", while ")}."`);
    }
  }
  return lines;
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

    const gainLines = compareGain(specsText);
    const gainRule = gainLines.length ? ` The noise and distortion figures of the gain settings have already been compared:
${gainLines.join("\n")}
When you recommend one of these gain settings, copy the quoted sentence for one mode exactly, and write nothing else about how the settings compare on noise, SNR, THD or IMD.` : "";

    const theater = mode === "theater";
    const theaterRule = theater ? ` For SENSITIVITY MATCH do not grade; it is calculated from your figures. For every speaker (not subwoofers), peak level = sensitivity in dB + 10 × log10(watts per channel of the amplifier driving it, 8 Ω, 2 channels driven). Report the speaker with the lowest peak level. Differences in sensitivity between speakers are not an issue; the receiver's level setup corrects them.` : "";
    const prompt = `Hi-fi compatibility expert. Use ONLY the exact specs below — never substitute values.

SPECS:
${specsText || componentList}

Connections: ${connectionList}${modeLine(mode, components)}

Work out every number before writing; the summary must use exactly the same values as the sections below it. When comparing figures, lower THD, IMD and noise are better and higher SNR is better. Check which way each figure points before calling a setting better, and if a setting you recommend is worse on a figure, say so as a trade-off.${HEADROOM_RULE}${gainRule}${hasPhono ? ` The phono resonance has already been calculated: copy the Resonance line below exactly and use only that figure and grade wherever resonance is mentioned.` : ""}${hasPowerAmp ? ` A Power Amplifier has no volume control. Follow the connections into it: if nothing before it sets the level (a preamplifier, an integrated amp or AV receiver pre-out, or a DAC or streamer with a variable output), say so as an issue with the {gain} tag.` : ""}${theaterRule}${/current[^\n:]*setting\s*:/i.test(specsText || "") ? ` Lines starting "Current … setting" are what the user has set now: for each, say in Issues & recommendations whether it matches your recommendation and, if not, what to change it to; do this even when no change is needed.` : ""}

Output EXACTLY (do not give an overall score; it is calculated separately):

IMPEDANCE MATCH: [Good/Acceptable/Poor or N/A] — [reason in under 12 words, with the key figures]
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
[up to two more, only if needed]

Write one to three recommendations. Each one fixes a problem in this system or names a setting or connection to change; start with any impedance or power shortfall. Do not add items that confirm what already works, repeat a spec, or describe amplifier headroom, and do not comment on what you left out. If nothing needs changing, write one item saying so. Keep each recommendation to 1–2 sentences with the exact setting and key figure. Start each one with exactly one tag in braces naming its main topic, chosen from: ${ISSUE_TAGS.map(t => "{" + t + "}").join(" ")}.`;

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
    // The model often keeps the quotation marks around the gain sentence; drop them.
    const unquoted = gainLines.reduce((t, l) => { const q = l.slice(l.indexOf('"')); return t.split(q).join(q.slice(1, -1)); }, rawText);
    let graded = theater ? gradeTheaterSensitivity(unquoted) : unquoted;
    const impedance = gradeImpedance(specsText, connections);
    if (impedance) graded = `IMPEDANCE MATCH: ${impedance}\n` + graded.replace(/^[^\w\n]*IMPEDANCE MATCH:.*\n?/gim, "").trimStart();
    const sensitivity = theater ? null : gradeStereoSensitivity(specsText, connections);
    if (sensitivity) graded = `SENSITIVITY MATCH: ${sensitivity}\n` + graded.replace(/^[^\w\n]*SENSITIVITY MATCH:.*\n?/gim, "").trimStart();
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
exports.compareGain = compareGain;
exports.takeIssueTags = takeIssueTags;
exports.readVerdicts = readVerdicts;
exports.gradeTheaterSensitivity = gradeTheaterSensitivity;
exports.gradeImpedance = gradeImpedance;
exports.gradeStereoSensitivity = gradeStereoSensitivity;
exports.ampLoad = ampLoad;
// Used by the upgrade advisor (_lib/upgrade-rules.js) and scripts/build-upgrade-index.js.
exports.parseSpecBlocks = parseSpecBlocks;
exports.readablePower = readablePower;
exports.computeScore = computeScore;
