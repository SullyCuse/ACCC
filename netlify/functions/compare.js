/**
 * AudioChainHiFi — Netlify Function: compare.js
 *
 * Returns a full structured spec sheet for a single component (the /compare page
 * calls this once per model, in parallel, then renders them side by side).
 *
 * Verified specs come from the SAME central Supabase `component_specs` table that
 * feeds analyze-specs.js — so a correction added once (via the Suggest/Edit Spec
 * flow or a direct upsert) is authoritative across BOTH the analyzer and compare.
 * When a component matches a verified row, those specs are injected into the AI
 * prompt as an authoritative override.
 *
 * Model note: Sonnet 5.5 at low effort. In a 2026-10 test against verified
 * component_specs rows it matched Haiku 4.5's correct answers but made ~40% fewer
 * wrong ones (it answers "N/A" instead of guessing), at about the same speed
 * (~7 s). Server-side fallback retries declines it covers. See CLAUDE.md table.
 *
 * Env: ANTHROPIC_API_KEY, SUPABASE_URL, SUPABASE_ANON_KEY (already configured).
 */

const https = require("https");
const { logEvent } = require("./_lib/log-event");
const { brandOf, dropElacSeries } = require("./_lib/brands");
const { getCorrections, loadRows } = require("./_lib/spec-db");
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

const MODEL      = "claude-sonnet-5-5";
const MAX_TOKENS = 2000;

/* ─── Fuzzy match (same algorithm as analyze-specs.js) ─────────── */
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
  name = name.replace(/^\s*trio(?=[\s-])/i, 'Kenwood');
  name = name.replace(/^\s*(?:b\s*&\s*w|b\s+and\s+w|bw|bowers\s*(?:&|and)?\s*wilkins)(?=[\s-]|$)/i, 'Bowers & Wilkins');
  name = name.replace(/^\s*arc(?=[\s-]|$)/i, 'Audio Research');
  if (/^\s*audio\s*research(?![a-z])/i.test(name)) name = name.replace(/(^|[^a-z])ref(?![a-z])\.?\s*/gi, '$1Reference ');
  if (/^\s*vandersteen(?![a-z])/i.test(name)) name = name.replace(/(^|\s)model\s+(?=\d+[a-z])/i, '$1').replace(/(?<![a-z])sig(?:nature)?\s*(?:3|iii)(?![a-z0-9])/i, 'Signature III').replace(/(?<![a-z])sig(?:nature)?\s*(?:2|ii)(?![a-z0-9])/i, 'Signature II').replace(/(?<![a-z0-9])2\s+(?=signature)/i, '2Ce ');
  name = name.replace(/^(\s*onkyo\s+)icon\s+/i, '$1');
  if (/^\s*klipsch(?![a-z])/i.test(name)) name = name.replace(/(?<![a-z])rp[\s-]*c(\d{3})/i, 'RP-$1C').replace(/(?<![a-z])rp[\s-]*(1[0246])sw(?![a-z])/i, (m, d) => 'RP-' + d + '00SW');
  if (/^\s*ps\s*audio(?![a-z])/i.test(name)) name = name.replace(/(?<![a-z0-9])p(\d{1,2})(?![a-z0-9])/i, 'Power Plant $1');
  name = name.replace(/^(\s*jds\s*labs\s+)o2(?![a-z0-9])/i, '$1Objective2').replace(/^(\s*jds\s*labs\s+(?:the\s+)?element\s*)([234])(?![a-z0-9])/i, (m, p, d) => p + ['II', 'III', 'IV'][d - 2]);
  name = name.replace(/^(\s*topping\s.*\d)d(?![a-z0-9])/i, '$1 Discrete');
  name = dropElacSeries(name);
  if (/^\s*(?:apple\s+)?(?:ipad|iphone|ipod|airpods|homepod|apple\s*tv)/i.test(name)) name = name.replace(/\bgen(?:eration|\.)?\s*(\d{1,2})\b/i, (m, d) => d + (['th', 'st', 'nd', 'rd'][d] || 'th') + ' generation');
  // "Mark" is the long form, and a digit can follow too, so "Mark II", "Mk 2" and
  // "Mk.II" all read "mk2". The numeral must end there (Mk1 is not Mk10).
  const mk = s => s.replace(/(?<![a-z])(?:mk|mark)[\s.\-]*(viii|vii|vi|v|iv|iii|ii|i|[ⅰ-ⅷⅠ-Ⅷ]|[1-9])(?![a-z0-9])/gi,
    (m, r) => 'mk' + (/\d/.test(r) ? r : /[ⅰ-ⅷ]/.test(r = r.toLowerCase()) ? r.charCodeAt(0) - 0x216f : ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii'].indexOf(r) + 1));
  const num = s => s.replace(/(^|[^a-z0-9])(?:n[°º]|№|no\.|no(?=\s)|#)\s*(?=\d)/gi, '$1N ');
  // "α" reads as "alpha" (Sansui AU-α607 = "AU-alpha607"); dropping it made
  // "AU-α317K" look like a variant of the different "AU-317".
  const greek = s => s.replace(/[αΑ]/g, 'alpha');
  const roman = s => s.replace(/(?<=[a-z0-9][\s\-]+|\d[a-z]?)(iv|iii|ii)(?![a-z0-9])/gi, r => 'mk' + ({ ii: 2, iii: 3, iv: 4 })[r.toLowerCase()]).replace(/powerplant/gi, 'power plant');
  const normalize = s => roman(mk(num(greek(s)))).toLowerCase().replace(/[^a-z0-9]/g, '');
  const tokenize = s => roman(mk(num(greek(s)))).toLowerCase().split(/[\s\-_.]+/).map(t => t.replace(/[^a-z0-9]/g,'')).filter(Boolean);
  const digits = s => (s.match(/[0-9]/g) || []).join('');
  const n = normalize(name);
  const nd = digits(n);
  const userTokens = tokenize(name);
  if (brandNames(corrections, normalize).has(n)) return null;
  const modelCode = s => tokenize(s).map((t, i, a) => /[0-9]/.test(t) ? ((i > 1 && /^[a-z]{1,3}$/.test(a[i - 1])) ? a[i - 1] : '') + t : '').join('');
  const VARIANT = /^(?:pro|plus|max|mini|lite|se|le|v\d+|\d+)$/;
  const clashes = keyTokens =>
    keyTokens.some((t, i) => !userTokens.includes(t) && VARIANT.test(t) && !keyTokens.slice(i + 1).some(u => userTokens.includes(u))) ||
    keyTokens.some((t, i) => t === 'signature' && !userTokens.includes(t) && keyTokens.slice(i + 1).every(u => /^v\d+$/.test(u))) ||
    userTokens.some((t, i) => i > 0 && !keyTokens.includes(t) && /^(?:pro|plus|max|mini|lite|se|le|v\d+)$/.test(t) && keyTokens.includes(userTokens[i - 1]));
  const VETO = {};
  const glued = s => /[a-z0-9]\+/i.test(s);
  const pick = cands => {
    cands = cands.filter(c => !(glued(c.k) && !glued(name) && cands.some(o => !glued(o.k) && normalize(o.k) === normalize(c.k))));
    const min = Math.min(...cands.map(c => c.score));
    const top = cands.filter(c => c.score === min);
    if (top.length !== 1) return undefined;
    return top[0].clash ? VETO : top[0].k;
  };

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
  if (!key && n.length >= 5) {
    const um = modelCode(name);
    let best = null, bestDist = Infinity, tie = false;
    for (const k of Object.keys(corrections)) {
      const nk = normalize(k);
      if (digits(nk) !== nd || modelCode(k) !== um) continue;
      const dist = levenshtein(n, nk);
      if (dist < bestDist) { bestDist = dist; best = k; tie = false; }
      else if (dist === bestDist) tie = true;
    }
    const maxDist = Math.min(2, Math.floor(n.length / 6) + 1);
    if (best && !tie && bestDist <= maxDist) key = best;
  }
  if (key && /^apple /i.test(key) && !/\d/.test(name) && normalize(key).replace(/^apple/, '') !== n.replace(/^(?:apple)+/, '')) return null;
  if (key && /^topping .*\d/i.test(key)) {
    const words = s => tokenize(s.replace(/\+/g, ' plus'));
    const typed = words(name), model = words(key).slice(1).join('');
    if (!typed.some((_, i) => typed.some((_, j) => typed.slice(i, j + 1).join('') === model))) return null;
  }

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

/* Turn a verified specs object into an authoritative correction block. */
function buildCorrectionBlock(match) {
  const lines = Object.entries(match.specs).map(([k, v]) => '  ' + k + ': ' + v).join('\n');
  return 'VERIFIED SPECS from the AudioChainHiFi verified-spec database — treat these as ' +
    'authoritative fact, overriding any conflicting data. Use them verbatim for the matching ' +
    'fields and fill remaining fields from your own knowledge:\n' +
    '  Component: ' + match.name + '\n' + lines + '\n\n';
}

const CORS = {
  'Content-Type':                 'application/json',
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

exports.handler = async (event) => {

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers: CORS, body: '' };
  }
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers: CORS, body: JSON.stringify({ error: 'Method not allowed' }) };
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: 'Server configuration error: API key not set.' }) };
  }

  let name, category, visit;
  try {
    ({ name, category, visit } = JSON.parse(event.body || '{}'));
  } catch (_) {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'Invalid JSON in request body' }) };
  }
  if (!name || !category) {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'Missing required fields: name and category' }) };
  }
  if (name.length > 200 || category.length > 100) {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'Input too long' }) };
  }
  name     = name.trim().replace(/[`\\]/g, '');
  category = category.trim().replace(/[`\\]/g, '');

  try {
    const { corrections } = await getCorrections();
    // Match on names, then fetch the matched row's specs.
    const hit = findCorrection(name, corrections);
    const rows = hit && await loadRows([hit.name]);
    const row = rows && rows.get(hit.name);
    const match = row ? { name: hit.name, specs: row.specs } : null;
    const parsed = await callClaude(buildSpecPrompt(name, category, match), MAX_TOKENS, apiKey);
    parsed.verified = !!match;   // flag so the UI can badge verified components
    // Name the DB row when it differs from what was typed, so a variant match
    // ("Fosi V3" -> "Fosi Audio V3") is visible to the user.
    const norm = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (match && norm(match.name) !== norm(name)) parsed.verifiedName = match.name;
    if (match && row.source_url) parsed.sourceUrl = row.source_url;
    await logEvent(event, 'compare', [{ name, category, verified: !!match, db_name: match ? match.name : null }], null, visit);
    return { statusCode: 200, headers: CORS, body: JSON.stringify(parsed) };
  } catch (err) {
    console.error('AudioChainHiFi compare error:', err.message);
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: err.message || 'Internal server error' }) };
  }
};

/* ─── Shared API fetch ───────────────────────────────────────── */
function callAPI(prompt, maxTokens, apiKey) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      model: MODEL,
      max_tokens: maxTokens,
      output_config: { effort: 'low' },
      fallbacks: 'default',
      messages: [{ role: 'user', content: prompt }],
    });
    const req = https.request({
      hostname: 'api.anthropic.com',
      path: '/v1/messages',
      method: 'POST',
      headers: {
        'Content-Type':      'application/json',
        'x-api-key':         apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-beta':    'server-side-fallback-2026-07-01',
        'Content-Length':    Buffer.byteLength(body),
      },
    }, res => { let d = ''; res.setEncoding('utf8'); res.on('data', c => d += c); res.on('end', () => resolve(d)); });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function callClaude(prompt, maxTokens, apiKey) {
  const raw = await callAPI(prompt, maxTokens, apiKey);
  const data = JSON.parse(raw);
  if (data.error) throw new Error(data.error.message);
  if (data.stop_reason === 'refusal') throw new Error('The AI declined to describe this component. Please try a different name.');
  const text = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  if (data.stop_reason === 'max_tokens') {
    console.error('compare truncated at max_tokens', JSON.stringify(data.usage));
    throw new Error('The AI response was cut off. Please try again.');
  }
  return extractJSON(text);
}

/* ─── Extract JSON robustly from AI response ─────────────────── */
function extractJSON(text) {
  if (!text) throw new Error('Empty response from AI');
  var cleaned = text
    .replace(/^```(?:json)?\s*/m, '')
    .replace(/\s*```\s*$/m, '')
    .trim();
  var start = cleaned.indexOf('{');
  if (start === -1) throw new Error('No JSON object in AI response');
  var depth = 0, end = -1;
  for (var i = start; i < cleaned.length; i++) {
    if      (cleaned[i] === '{') depth++;
    else if (cleaned[i] === '}') { depth--; if (depth === 0) { end = i; break; } }
  }
  if (end === -1) throw new Error('Malformed JSON: unmatched braces');
  var jsonStr = cleaned.slice(start, end + 1);
  try {
    return JSON.parse(jsonStr);
  } catch (e) {
    return JSON.parse(jsonStr.replace(/,(\s*[}\]])/g, '$1'));
  }
}

/* ─── Prompt: Full component specification ───────────────────── */
function buildSpecPrompt(name, category, match) {
  const correctionBlock = match ? buildCorrectionBlock(match) : '';

  return 'You are a hi-fi audio equipment database. Return technical specifications for the component below.\n\n' +
    'CRITICAL: Return ONLY a raw JSON object. No markdown, no code fences, no preamble, no trailing text. Start with { and end with }.\n\n' +
    'Category: ' + category + '\n' +
    'Component: "' + name + '"\n\n' +
    correctionBlock +
    'SPECS REQUIREMENT: You MUST populate the "specs" object with at least 6 real key-value pairs. ' +
    'Use official manufacturer data first, then Stereophile, What Hi-Fi, Audio Science Review, The Absolute Sound, or Rtings.com. ' +
    'Do NOT return an empty specs object. For well-known products provide all specs you have. ' +
    'For obscure products include whatever is available and note limitations in the summary.\n\n' +
    'ACCURACY RULES:\n' +
    '- Use "N/A" only for individual values you cannot confirm — not as a reason to omit entire fields or return an empty specs object.\n' +
    '- SPEAKER EXCEPTION: enclosure type (bookshelf vs floorstander) must come from a verified source only. Do not infer from model name or siblings.\n' +
    '- If a product is genuinely obscure, say so in the summary but still populate every spec field you can.\n\n' +
    'Return this exact JSON structure with ALL fields populated:\n\n' +
    '{\n' +
    '  "brand": "Manufacturer name only",\n' +
    '  "model": "Model name only (no brand prefix)",\n' +
    '  "fullName": "Brand and model as one string",\n' +
    '  "msrpUSD": "e.g. $2499",\n' +
    '  "yearIntroduced": "e.g. 2021 or 2019-present",\n' +
    '  "specs": {\n' +
    '    "Spec Name 1": "value with units",\n' +
    '    "Spec Name 2": "value with units",\n' +
    '    "Spec Name 3": "value with units",\n' +
    '    "Spec Name 4": "value with units",\n' +
    '    "Spec Name 5": "value with units",\n' +
    '    "Spec Name 6": "value with units"\n' +
    '  },\n' +
    '  "dimensions": {\n' +
    '    "width":  "e.g. 440mm (17.3in)",\n' +
    '    "height": "e.g. 116mm (4.6in)",\n' +
    '    "depth":  "e.g. 380mm (15.0in)",\n' +
    '    "weight": "e.g. 8.4kg (18.5lbs)"\n' +
    '  },\n' +
    '  "notableFeatures": ["Feature 1", "Feature 2", "Feature 3", "Feature 4"],\n' +
    '  "summary": "2-3 sentences on sonic character, build quality, and ideal use case. If data is limited, state that clearly.",\n' +
    '  "strengths": ["Strength 1", "Strength 2", "Strength 3"],\n' +
    '  "considerations": ["Consideration 1", "Consideration 2"],\n' +
    '  "manufacturerUrl": "https://www.official-manufacturer-homepage.com",\n' +
    '  "ratings": null\n' +
    '}\n\n' +
    'manufacturerUrl RULES: the manufacturer\'s own root homepage (not a distributor, retailer, or product sub-page), starting with https://. If unsure, use "".\n\n' +
    'RATINGS — populate ONLY when category is Loudspeakers/Speakers. For all other categories set "ratings": null.\n' +
    'For speakers, replace "ratings": null with this object:\n' +
    '  "ratings": {\n' +
    '    "detailClarity": <integer 1-10, where 1=very dull/rolled-off, 10=highly detailed/extended>,\n' +
    '    "bass": <integer 1-10, where 1=very thin/lean, 10=very powerful/heavy>,\n' +
    '    "vocals": <integer 1-10, where 1=recessed/laid-back, 10=very forward/prominent>,\n' +
    '    "soundProfile": <integer 1-10, where 1=very warm, 5=neutral, 10=very bright>\n' +
    '  }\n' +
    'Base ratings on published professional reviews. For speakers ALWAYS return the ratings object (never null) — only set an INDIVIDUAL field to null when you truly lack review data for that one metric; do not guess, and do not null the whole object.\n\n' +
    'Spec fields to include (8-12 most relevant for the category):\n' +
    'AMPLIFIER / INTEGRATED AMPLIFIER: Output Power (8Ω stereo), Output Power (4Ω stereo), Output Power (8Ω mono if applicable), THD+N, Signal-to-Noise Ratio, Frequency Response, Damping Factor, Input Impedance, Class of Operation, Inputs, Outputs, Headphone Output\n' +
    'PREAMPLIFIER: Gain, THD+N, SNR, Frequency Response, Input Impedance, Output Impedance, Channel Separation, Inputs, Outputs, Power Supply\n' +
    'PHONO PREAMP: Gain (MM), Gain (MC), RIAA Accuracy, SNR (MM), SNR (MC), Input Impedance (MM), Input Impedance (MC), Output Impedance, Subsonic Filter, Power Supply\n' +
    'TURNTABLE: Drive Type, Motor Type, Speeds, Platter Material, Platter Weight, Wow & Flutter, Signal-to-Noise Ratio, Included Tonearm, Anti-Skate, Built-in Phono Stage\n' +
    'TONEARM: Effective Length, Mounting Distance, Overhang, Offset Angle, Effective Mass, Bearing Type, Headshell Mount, VTA Adjustment, Anti-Skating\n' +
    'CARTRIDGE: Type (MM/MC/MI), Output Voltage, Channel Separation, Channel Balance, Frequency Response, Tracking Force (recommended), Compliance, Stylus Shape, Cantilever Material, Loading Impedance\n' +
    'DAC: DAC Chip(s), Max PCM Resolution, DSD Support, Dynamic Range, THD+N, SNR, Digital Inputs, Analog Outputs, Headphone Output, USB Class\n' +
    'STREAMER: Supported Streaming Services, Max PCM Resolution, DSD Support, Network Connectivity, Analog Outputs, Digital Outputs, Built-in DAC, Control App, Roon Ready\n' +
    'CD PLAYER: Type (Player/Transport), DAC Chip(s), Transport Mechanism, Frequency Response, THD+N, SNR, Dynamic Range, Formats (CD/SACD/CD-R/MP3), Analog Outputs, Digital Outputs, Digital Inputs\n' +
    'TUNER: Bands (FM/AM/DAB), FM Usable Sensitivity, FM 50 dB Quieting Sensitivity, FM SNR (stereo), FM Stereo Separation, FM Selectivity, FM Capture Ratio, FM THD (stereo), Frequency Response, Presets, Outputs\n' +
    'CASSETTE DECK: Heads (number and type), Transport (single/dual capstan), Noise Reduction, Tape Types, Frequency Response (by tape type), Wow & Flutter, SNR, THD, Auto Reverse, Bias Fine-Tune / Calibration\n' +
    'RECORDER (reel-to-reel, DAT, MiniDisc, CD recorder): Format, Tape Speeds or Sampling Rates, Heads, Frequency Response, Wow & Flutter (tape), SNR, Dynamic Range (digital), THD, Inputs, Outputs, Max Reel Size (reel-to-reel)\n' +
    'SPEAKERS: Frequency Response, Sensitivity (dB/W/m), Nominal Impedance, Minimum Impedance, Woofer Size, Tweeter Type, Enclosure Type, Crossover Frequency, Recommended Amplifier Power\n' +
    'HEADPHONES: Driver Type, Driver Size, Frequency Response, Impedance, Sensitivity (dB/mW), THD, Weight (without cable), Cable Length, Connector Type, Wearing Style';
}
