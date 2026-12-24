const https = require("https");
const crypto = require("crypto");
const { logEvent } = require("./_lib/log-event");
const CONN_TYPES = require("./_lib/conn-types");
const { brandOf, dropElacSeries } = require("./_lib/brands");
const { getCorrections, loadRows } = require("./_lib/spec-db");
// Every brand in the catalogue, normalized, plus the first word of each multi-word
// brand ("Fosi" for "Fosi Audio"); built once per catalogue object.
const brandCache = new WeakMap();
function brandNames(corrections, normalize) {
  let set = brandCache.get(corrections);
  if (!set) {
    set = new Set();
    for (const k of Object.keys(corrections)) {
      const b = brandOf(k);
      set.add(normalize(b));
      if (b.includes(" ")) set.add(normalize(b.split(" ")[0]));
    }
    brandCache.set(corrections, set);
  }
  return set;
}

function levenshtein(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const curr = [i];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = curr;
  }
  return prev[n];
}

function findCorrection(name, corrections) {
  // Trio was Kenwood's home-market brand; the DB stores those models as "Kenwood …".
  name = name.replace(/^\s*trio(?=[\s-])/i, 'Kenwood');
  // B&W, BW and "Bowers and Wilkins" are stored as "Bowers & Wilkins …".
  name = name.replace(/^\s*(?:b\s*&\s*w|b\s+and\s+w|bw|bowers\s*(?:&|and)?\s*wilkins)(?=[\s-]|$)/i, 'Bowers & Wilkins');
  // ARC is Audio Research's own abbreviation, and "Ref" its short form for the
  // Reference series: "ARC Ref 150" = "Audio Research Reference 150".
  name = name.replace(/^\s*arc(?=[\s-]|$)/i, 'Audio Research');
  if (/^\s*audio\s*research(?![a-z])/i.test(name)) name = name.replace(/(^|[^a-z])ref(?![a-z])\.?\s*/gi, '$1Reference ');
  // Vandersteen: "sig3" / "Signature 3" = "Signature III", a bare "2" before
  // Signature is the 2Ce (its only Signature model), and "Model 2Ci" = "2Ci".
  if (/^\s*vandersteen(?![a-z])/i.test(name)) name = name.replace(/(^|\s)model\s+(?=\d+[a-z])/i, '$1').replace(/(?<![a-z])sig(?:nature)?\s*(?:3|iii)(?![a-z0-9])/i, 'Signature III').replace(/(?<![a-z])sig(?:nature)?\s*(?:2|ii)(?![a-z0-9])/i, 'Signature II').replace(/(?<![a-z0-9])2\s+(?=signature)/i, '2Ce ');
  // Onkyo sold the M-80 and P-80 as its "Icon" series; the DB names omit it.
  name = name.replace(/^(\s*onkyo\s+)icon\s+/i, '$1');
  // Klipsch: "RP c504" = "RP-504C", and "RP-14SW" is shorthand for "RP-1400SW".
  if (/^\s*klipsch(?![a-z])/i.test(name)) name = name.replace(/(?<![a-z])rp[\s-]*c(\d{3})/i, 'RP-$1C').replace(/(?<![a-z])rp[\s-]*(1[0246])sw(?![a-z])/i, (m, d) => 'RP-' + d + '00SW');
  // PS Audio: "P12" / "Stellar P3" are shorthand for its Power Plants.
  if (/^\s*ps\s*audio(?![a-z])/i.test(name)) name = name.replace(/(?<![a-z0-9])p(\d{1,2})(?![a-z0-9])/i, 'Power Plant $1');
  // JDS Labs: "O2" is the Objective2, and "Element 3" the Element III.
  name = name.replace(/^(\s*jds\s*labs\s+)o2(?![a-z0-9])/i, '$1Objective2').replace(/^(\s*jds\s*labs\s+(?:the\s+)?element\s*)([234])(?![a-z0-9])/i, (m, p, d) => p + ['II', 'III', 'IV'][d - 2]);
  // Topping: "A90D" is short for "A90 Discrete".
  name = name.replace(/^(\s*topping\s.*\d)d(?![a-z0-9])/i, '$1 Discrete');
  name = dropElacSeries(name);
  // Apple: "iPad Generation 9" / "Gen. 9" = "iPad (9th generation)".
  if (/^\s*(?:apple\s+)?(?:ipad|iphone|ipod|airpods|homepod|apple\s*tv)/i.test(name)) name = name.replace(/\bgen(?:eration|\.)?\s*(\d{1,2})\b/i, (m, d) => d + (['th', 'st', 'nd', 'rd'][d] || 'th') + ' generation');
  // Mark suffixes: Roman numerals read as digits, so "MKIII", "Mk III" and "MKⅢ" all match "MK3".
  // Applied before roman(), which would otherwise read the "II" of "Mk II" as a second mark.
  // "Mark" is the long form, and a digit can follow too, so "Mark II", "Mk 2" and
  // "Mk.II" all read "mk2". The numeral must end there (Mk1 is not Mk10).
  const mk = s => s.replace(/(?<![a-z])(?:mk|mark)[\s.\-]*(viii|vii|vi|v|iv|iii|ii|i|[ⅰ-ⅷⅠ-Ⅷ]|[1-9])(?![a-z0-9])/gi,
    (m, r) => 'mk' + (/\d/.test(r) ? r : /[ⅰ-ⅷ]/.test(r = r.toLowerCase()) ? r.charCodeAt(0) - 0x216f : ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii'].indexOf(r) + 1));
  // Number signs before a model number read alike, so "No. 3", "No 3", "#3", "Nº3"
  // and "№3" match "N°3" (Focal) and "N°3" matches "No. 3" (Sumiko). "No" counts
  // only with a dot or a space, so model codes like "TX-NR1008" are untouched.
  const num = s => s.replace(/(^|[^a-z0-9])(?:n[°º]|№|no\.|no(?=\s)|#)\s*(?=\d)/gi, '$1N ');
  // "α" reads as "alpha" (Sansui AU-α607 = "AU-alpha607"); dropping it made
  // "AU-α317K" look like a variant of the different "AU-317".
  const greek = s => s.replace(/[αΑ]/g, 'alpha');
  // A standalone "II"/"III"/"IV" after a model reads as a mark ("VT100 II" =
  // "VT100 Mk II"); "PowerPlant" and "Power Plant" are the same words.
  const roman = s => s.replace(/(?<=[a-z0-9][\s\-]+|\d[a-z]?)(iv|iii|ii)(?![a-z0-9])/gi, r => 'mk' + ({ ii: 2, iii: 3, iv: 4 })[r.toLowerCase()]).replace(/powerplant/gi, 'power plant');
  const normalize = s => roman(mk(num(greek(s)))).toLowerCase().replace(/[^a-z0-9]/g, '');
  const tokenize = s => roman(mk(num(greek(s)))).toLowerCase().split(/[\s\-_.]+/).map(t => t.replace(/[^a-z0-9]/g,'')).filter(Boolean);
  const digits = s => (s.match(/[0-9]/g) || []).join('');
  const n = normalize(name);
  const nd = digits(n);
  const userTokens = tokenize(name);
  // A brand on its own ("marantz") names no product: never bind it to whichever
  // of that brand's models has the shortest name. No row is named by a brand alone.
  if (brandNames(corrections, normalize).has(n)) return null;
  // Model code: the tokens containing digits, each joined to a preceding
  // 1–3 letter token that isn't the brand ("NAD C 538" -> "c538", "NAD 3020A" ->
  // "3020a", "Pioneer SX-1250" -> "sx1250", so it never fuzzes to "PL-1250").
  const modelCode = s => tokenize(s).map((t, i, a) => /[0-9]/.test(t) ? ((i > 1 && /^[a-z]{1,3}$/.test(a[i - 1])) ? a[i - 1] : '') + t : '').join('');
  // A variant word after the shared model name makes a different product of the
  // series ("UA1" vs "UA1 Pro", "ZEN DAC" vs "ZEN DAC 3", "PB-1000" vs "PB-1000 Pro").
  // A name-part match that adds one, or drops a typed one, names another model.
  // Before the model it is a series name ("Polk DSW Pro 440"). A typed one counts
  // only right after the model name, since typed extras are often ratings
  // ("607 S3, 8 ohm", "250 W RMS, 500W Max").
  const VARIANT = /^(?:pro|plus|max|mini|lite|se|le|v\d+|\d+)$/;
  const clashes = keyTokens =>
    keyTokens.some((t, i) => !userTokens.includes(t) && VARIANT.test(t) && !keyTokens.slice(i + 1).some(u => userTokens.includes(u))) ||
    // "Signature" before only a version ("ZEN DAC Signature V2") is a variant too.
    keyTokens.some((t, i) => t === 'signature' && !userTokens.includes(t) && keyTokens.slice(i + 1).every(u => /^v\d+$/.test(u))) ||
    userTokens.some((t, i) => i > 0 && !keyTokens.includes(t) && /^(?:pro|plus|max|mini|lite|se|le|v\d+)$/.test(t) && keyTokens.includes(userTokens[i - 1]));
  // Lowest score wins. A tie is ambiguous and falls through to the next step; a
  // winner that clashes names another model, so the lookup ends with no match
  // (VETO) rather than letting a looser step guess. A plus model whose plain twin
  // is also a candidate drops out first ("Arcam A15 black" -> "A15", not a tie with "A15+").
  const VETO = {};
  const glued = s => /[a-z0-9]\+/i.test(s);
  const pick = cands => {
    cands = cands.filter(c => !(glued(c.k) && !glued(name) && cands.some(o => !glued(o.k) && normalize(o.k) === normalize(c.k))));
    const min = Math.min(...cands.map(c => c.score));
    const top = cands.filter(c => c.score === min);
    if (top.length !== 1) return undefined;
    return top[0].clash ? VETO : top[0].k;
  };

  // 1. Exact normalized match. Here alone "+" reads as "plus", so "Halo A23+"
  //    and "Halo A23" stay different products; later steps drop "+" as before.
  const plusNorm = s => normalize(s.replace(/\+/g, ' plus'));
  const np = plusNorm(name);
  let key = Object.keys(corrections).find(k => plusNorm(k) === np);

  // 1b. A typed "+" names the plus model: match whole words with "+" kept as
  //     part of its token, so "Emotiva A2+" binds to "Emotiva BasX A2+" before
  //     step 2 can read "a2" as the start of "A2mini". Fewest extra words wins;
  //     a tie falls through.
  if (!key && name.includes('+')) {
    const plusTokens = s => tokenize(s.replace(/\+/g, 'plus'));
    const want = plusTokens(name);
    let best = null, bestExtra = Infinity, tie = false;
    for (const k of Object.keys(corrections)) {
      if (!k.includes('+')) continue;
      const have = plusTokens(k);
      if (digits(normalize(k)) !== nd || !want.every(t => have.includes(t))) continue;
      const extra = have.length - want.length;
      if (extra < bestExtra) { bestExtra = extra; best = k; tie = false; }
      else if (extra === bestExtra) tie = true;
    }
    if (best && !tie) key = best;
  }

  // 2. Substring match (handles "Parasound 275" vs "Parasound 275 v1").
  //    Prefer the closest length, so "KEF LS50" binds to "KEF LS50 Meta" rather
  //    than "KEF LS50 Wireless II", but never to a variant (see clashes()).
  //    Whole-word matches outrank partial ones, so "Schiit Loki" never binds
  //    to "Schiit Lokius". A tie
  //    falls through to later steps. A partial match must keep the same digits,
  //    so "Pioneer PL-518" never binds to "Pioneer PL-5".
  if (!key) {
    const cands = [];
    for (const k of Object.keys(corrections)) {
      const nk = normalize(k);
      if (!nk.includes(n) && !n.includes(nk)) continue;
      const keyTokens = tokenize(k);
      const whole = nk.includes(n) ? userTokens.every(t => keyTokens.includes(t))
                                   : keyTokens.every(t => userTokens.includes(t));
      if (!whole && digits(nk) !== nd) continue;
      cands.push({ k, score: Math.abs(nk.length - n.length) + (whole ? 0 : 1000), clash: whole && clashes(keyTokens) });
    }
    key = pick(cands);
    if (key === VETO) return null;
  }

  // 3. Token subset match (handles "Wharfedale 5.1" vs "Wharfedale Evo 5.1").
  //    Digit runs must match: tokenizing on "." splits "5.1" into ["5","1"], so
  //    without this guard a "5.x" model would bind to "5.1" (both share token "5").
  //    Prefer the candidate with the fewest extra tokens, so "Fosi V3" binds to
  //    "Fosi Audio V3" rather than "Fosi Audio V3 Mono"; a tie is ambiguous and
  //    falls through.
  if (!key && userTokens.length > 0) {
    const cands = [];
    for (const k of Object.keys(corrections)) {
      const keyTokens = tokenize(k);
      if (digits(normalize(k)) !== nd || !userTokens.every(t => keyTokens.includes(t))) continue;
      cands.push({ k, score: keyTokens.length - userTokens.length, clash: clashes(keyTokens) });
    }
    key = pick(cands);
    if (key === VETO) return null;
  }

  // 4. Fuzzy fallback for letter typos (handles "Wharefedale" -> "Wharfedale").
  //    Conservative on purpose: the model code must match exactly, so a typo can
  //    never bind "5.1" to "5.2", nor "3020A" to "D 3020" (same digits, different
  //    product). Requires a single unambiguous nearest candidate within a small
  //    edit distance — ties or anything farther fall back to AI.
  if (!key && n.length >= 5) {
    const um = modelCode(name);
    let best = null, bestDist = Infinity, tie = false;
    for (const k of Object.keys(corrections)) {
      const nk = normalize(k);
      if (digits(nk) !== nd || modelCode(k) !== um) continue; // different model -> different product
      const dist = levenshtein(n, nk);
      if (dist < bestDist) { bestDist = dist; best = k; tie = false; }
      else if (dist === bestDist) tie = true;
    }
    const maxDist = Math.min(2, Math.floor(n.length / 6) + 1);
    if (best && !tie && bestDist <= maxDist) key = best;
  }

  // Apple reuses its product names, so one typed without a number ("Apple TV",
  // "iPad Air") names a whole series: it matches only a row called exactly that.
  if (key && /^apple /i.test(key) && !/\d/.test(name) && normalize(key).replace(/^apple/, '') !== n.replace(/^(?:apple)+/, '')) return null;

  // Topping reuses a model number for each new version ("L30" / "L30 II", "MX3" /
  // "MX3s", "DX3 Pro" / "DX3 Pro+"), and the older ones aren't in the database. A
  // numbered Topping row must have its whole model name typed, or it is another product.
  if (key && /^topping .*\d/i.test(key)) {
    const words = s => tokenize(s.replace(/\+/g, ' plus'));
    const typed = words(name), model = words(key).slice(1).join('');
    if (!typed.some((_, i) => typed.some((_, j) => typed.slice(i, j + 1).join('') === model))) return null;
  }

  // A trailing product word ("Emotiva PT2 Pre-Amplifier") can keep a name from
  // matching: retry without it, but never accept a row named for a different
  // kind of product ("A5" + "Integrated Amplifier" must not become "A5 Preamplifier").
  // What is left must still hold a model number, or it names only a brand.
  if (!key) {
    const desc = /\s+(?:integrated\s+|power\s+|stereo\s+)?(?:pre-?\s*amp(?:lifier)?|amp(?:lifier)?|receiver|speakers?|subwoofer|turntable)\s*$/i;
    const bare = name.replace(desc, '');
    if (bare !== name && /\d/.test(bare)) {
      const r = findCorrection(bare, corrections);
      if (r && !desc.test(r.name)) return r;
    }
  }

  return key ? { name: key, specs: corrections[key] } : null;
}

function formatCorrectedSpecs(name, type, specs) {
  const lines = Object.entries(specs).map(([k, v]) => `- ${k}: ${v}`).join("\n");
  return `**${name} (${type})**\n${lines}`;
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return { statusCode: 405, body: "Method not allowed" };
  const headers = { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" };

  try {
    const { components, connections, visit, run, checkOnly } = JSON.parse(event.body);
    if (checkOnly && (!Array.isArray(components) || components.length > 30 || components.some(c => !c || typeof c.name !== "string"))) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: "Bad system" }) };
    }
    const typeLabels = {
      amp:"Integrated Amplifier", poweramp:"Power Amplifier", avr:"AV Receiver", headamp:"Headphone Amplifier", subwoofer:"Subwoofer", tuner:"Tuner", tv:"TV", computer:"Computer / Tablet / Phone", preamp:"Preamplifier", speakers:"Speakers", dac:"DAC",
      turntable:"Turntable", tonearm:"Tonearm", cartridge:"Cartridge",
      phonopre:"Phono Preamp", streamer:"Streamer", cdplayer:"CD / Blu-ray Player", cassettedeck:"Cassette Deck", recorder:"Recorder",
      cables:"Cables", headphones:"Headphones", other:"Other"
    };
    const specFields = {
      amp:       "power output (W/ch), input impedance (Ω), input sensitivity (mV)",
      poweramp:  "power output (W/ch into 8 Ω and 4 Ω), input sensitivity (V), input impedance (kΩ), gain (dB)",
      avr:       "channels, power output (W/ch, 2 channels driven, 8 Ω), minimum speaker impedance (Ω), HDMI/eARC inputs, pre-outs",
      headamp:   "power output (mW into 32 Ω and 300 Ω), output impedance (Ω), gain (dB), input impedance (kΩ)",
      subwoofer: "amplifier power (W), driver size, frequency response (Hz), inputs (LFE/RCA/speaker level), input impedance",
      tuner:     "bands, FM usable sensitivity, S/N ratio (dB), stereo separation (dB), output level (mV)",
      tv:        "audio outputs (HDMI eARC/ARC, optical, line/headphone out), fixed or variable output level",
      computer:  "audio outputs (USB, headphone jack, Bluetooth codecs)",
      preamp:    "gain (dB), input impedance (kΩ), output impedance (Ω)",
      speakers:  "nominal impedance (Ω), minimum impedance (Ω), sensitivity (dB/W/m), power handling (W)",
      dac:       "output voltage (Vrms), output impedance (Ω), THD+N",
      turntable: "drive type, speeds (RPM), tonearm effective mass (g)",
      tonearm:   "effective mass (g), effective length (mm), mounting type",
      cartridge: "type (MM/MC), output voltage (mV), dynamic compliance (µm/mN; state 10Hz or 100Hz), weight (g), internal impedance (Ω), tracking force (g), recommended loading (Ω), channel separation (dB)",
      phonopre:  "MM gain (dB), MC gain (dB), MM input impedance (kΩ), MC input impedance (Ω), output voltage",
      streamer:  "digital outputs, supported formats",
      cdplayer:  "disc types played (CD/SACD/DVD/Blu-ray), analog output voltage (Vrms, or 'none' if it has no analog outputs), digital outputs (coaxial/optical/HDMI), THD",
      cassettedeck: "heads, noise reduction, frequency response by tape type, wow & flutter (%), S/N ratio (dB), line output level, input sensitivity",
      recorder:  "format (reel-to-reel/DAT/MiniDisc/8-track), frequency response, wow & flutter (%), S/N ratio (dB), line input/output levels, digital inputs/outputs",
      headphones:"impedance (Ω), sensitivity (dB/mW)",
      cables:    "type, impedance",
      other:     "key electrical specs"
    };

    let { corrections, ok: dbOk } = await getCorrections();
    // Match on names, then fetch the matched rows' specs in one query.
    const matches = components.map(c => findCorrection(c.name, corrections));
    const rows = await loadRows(matches.filter(Boolean).map(m => m.name));
    if (!rows) dbOk = false;
    const correctedBlocks = [];
    const needsAI = [];
    const verifiedNames = [];   // components whose specs came from the reported DB (not AI)
    const verifiedAs = {};      // typed name -> DB row name, only when they differ
    const dbNames = {};         // typed name -> DB row name, for every match (usage log)
    const sourceUrls = {};      // typed name -> DB row's product page, when it has one
    const specHashes = {};      // typed name -> short fingerprint of the DB specs (saved-system alerts)
    const norm = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');

    components.forEach((c, i) => {
      const row = matches[i] && rows && rows.get(matches[i].name);
      const corrected = row && { name: matches[i].name, specs: row.specs };
      if (corrected) {
        correctedBlocks.push(formatCorrectedSpecs(c.name, typeLabels[c.type] || c.type, corrected.specs));
        verifiedNames.push(c.name);
        dbNames[c.name] = corrected.name;
        specHashes[c.name] = crypto.createHash("sha1").update(JSON.stringify(corrected.specs)).digest("hex").slice(0, 12);
        if (norm(corrected.name) !== norm(c.name)) verifiedAs[c.name] = corrected.name;
        if (row.source_url) sourceUrls[c.name] = row.source_url;
      } else {
        needsAI.push({ index: i, component: c });
      }
    });

    // Saved-system check: report which components match the DB and a fingerprint
    // of their specs, so the page can tell a returning visitor what changed.
    // No AI call and no usage-log row, since nothing is being analyzed.
    if (checkOnly) {
      return { statusCode: 200, headers, body: JSON.stringify({ dbOk, dbNames, specHashes }) };
    }

    // Look up AI specs in parallel batches of at most AI_BATCH components. One call
    // for a large system (14 non-DB parts) ran into max_tokens at ~21-24 s; batches
    // keep each call short and its output within the cap.
    const AI_BATCH = 5;
    const lookup = async (batch) => {
      const numberedList = batch.map(({ index, component: c }) => {
        return `${index + 1}. [${typeLabels[c.type] || c.type}] ${c.name}\n   Required: ${specFields[c.type] || "key specs"}`;
      }).join("\n");

      const prompt = `You are an audio equipment specifications database with expert knowledge of hi-fi components. For each component below, report the exact published manufacturer specifications.

IMPORTANT:
- If you know this EXACT model: state its specs precisely
- If NOT certain: add "⚠ Specs shown are for [similar model] — exact specs for [entered model] not confirmed" then provide your best known specs
- Never skip a component. Estimate with (~) only if no data available.
- NEVER ask clarifying questions. NEVER request more information. Always output spec blocks — one per component, no exceptions.

${numberedList}

Output one block per component:
**[Name] ([Type])**
- spec: value

All ${batch.length} components required. No summary text. No questions.`;

      const body = JSON.stringify({
        model: "claude-sonnet-5-5",
        max_tokens: 2500,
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
        }, res => { let d = ""; res.setEncoding("utf8"); res.on("data", c => d += c); res.on("end", () => resolve(d)); });
        req.on("error", reject);
        req.write(body);
        req.end();
      });

      const parsed = JSON.parse(raw);
      if (parsed.error) throw new Error(parsed.error.message);
      if (parsed.stop_reason === "refusal") throw new Error("The AI declined to look up these components. Please try again.");
      let text = (parsed.content || []).filter(b => b.type === "text").map(b => b.text).join("");
      // Markdown output does not fail when cut off, so flag it instead of
      // passing silently truncated specs on to analyze-chain/analyze-summary.
      if (parsed.stop_reason === "max_tokens") {
        console.error("analyze-specs truncated at max_tokens", JSON.stringify(parsed.usage));
        text += "\n\n**Spec Lookup Incomplete**\n" +
          "⚠ The AI spec lookup was cut off, so the last component above may be missing specs. Re-run the analysis for complete specs.";
      }
      return text;
    };

    let aiText = "";
    if (needsAI.length > 0) {
      // Spread evenly (e.g. 14 -> 5/5/4, 6 -> 3/3) so no batch is much slower than the rest.
      const n = Math.ceil(needsAI.length / AI_BATCH), size = Math.ceil(needsAI.length / n);
      const batches = [];
      for (let i = 0; i < needsAI.length; i += size) batches.push(needsAI.slice(i, i + size));
      aiText = (await Promise.all(batches.map(lookup))).map(t => t.trim()).join("\n\n");
    }

    const correctedSection = correctedBlocks.length > 0
      ? correctedBlocks.join("\n\n") + "\n\n"
      : "";

    // When the verified-spec DB was unreachable, every block above is an AI
    // estimate. Lead with a notice block so the UI can't be mistaken for verified
    // specs. Formatted as a header + ⚠ line so renderCompSpecs shows it as a card.
    const dbBanner = dbOk ? "" :
      "**Specs Database Temporarily Unavailable**\n" +
      "⚠ The component specs below are AI estimates and were not verified against the corrections database. Try again in a moment for verified values.\n\n";

    // Cable types as {from, to, type}, ends as positions in the logged components
    // (logEvent keeps the first 30). Only the select's fixed types; never free text.
    const pos = new Map(components.map((c, i) => [c.id, i]));
    const connLog = (Array.isArray(connections) ? connections : [])
      .map(c => ({ from: pos.get(c && c.fromId), to: pos.get(c && c.toId), type: c && c.type }))
      .filter(c => c.from < 30 && c.to < 30 && CONN_TYPES.includes(c.type))
      .slice(0, 60);
    await logEvent(event, "analyzer", components.map(c => ({
      name: c.name, category: c.type, verified: verifiedNames.includes(c.name), db_name: dbNames[c.name] || null
    })), null, visit, connLog, run);

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ text: (dbBanner + correctedSection + aiText).trim(), verified: verifiedNames, verifiedAs, sourceUrls, dbNames, specHashes, dbOk })
    };
  } catch (e) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: e.message }) };
  }
};
