const https = require("https");
const { loadRows } = require("./_lib/spec-db");
const { brandOf } = require("./_lib/brands");
const { logEvent } = require("./_lib/log-event");
const { readSystem, weakLink, shortlist, check, firstChoice } = require("./_lib/upgrade-rules");

// "What should I upgrade?" on the analyzer, run only when the visitor asks. Code finds
// the weak link and the database models that fix it (_lib/upgrade-rules.js); the AI
// chooses up to three of those by number and says why, so it can't name a model that
// isn't in the database or didn't pass. One call per kind of change, in parallel.

const headers = { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" };
const BUDGETS = { any: "", u500: "under $500", u1500: "$500 to $1,500", u5000: "$1,500 to $5,000", over: "over $5,000" };
const KINDS = ["amp", "speakers"];

const SCHEMA = {
  type: "object", additionalProperties: false, required: ["picks"],
  properties: { picks: { type: "array", items: {
    type: "object", additionalProperties: false, required: ["number", "why", "tradeoff"],
    properties: { number: { type: "integer" }, why: { type: "string" }, tradeoff: { type: "string" } }
  } } }
};

// The spec rows that help tell models apart; the full sheets would be far too long.
const FACTS = {
  amp: /^type$|^inputs?$|phono|(analogu?e|digital|line|audio).*input|bluetooth|stream|hdmi|headphone|^outputs?$|class|^(net )?weight/i,
  speakers: /type|enclosure|driver|woofer|bass ext|frequency (range|response)|dimension|height|^(net )?weight|recommended/i
};
function facts(kind, specs, limit) {
  return specs.filter(([k]) => FACTS[kind].test(k) && !/sensitivity|impedance|ratio|distortion|gain/i.test(k))
    .map(([k, v]) => `${k}: ${v.replace(/\s+/g, " ").slice(0, 90)}`).join("; ").slice(0, limit);
}

function prompt(kind, sys, link, options, components, budget, includeOld) {
  const now = sys[kind === "amp" ? "amp" : "spk"], kept = sys[kind === "amp" ? "spk" : "amp"];
  const what = kind === "amp" ? "integrated amplifier" : "pair of main speakers";
  return `You help someone choose a replacement ${what} for a 2-channel hi-fi system.

THEIR SYSTEM:
${components.map(c => `- ${c.name} (${c.type})`).join("\n")}

BEING REPLACED: ${now.name}. ${facts(kind, now.specs, 500)}
STAYING: ${kept.name}. ${facts(kind === "amp" ? "speakers" : "amp", kept.specs, 500)}
THE PROBLEM: ${link === "sensitivity" ? `not enough clean volume (peaks at ${sys.now.peak} dB at 1 m)` : sys.now.impedanceLine}

Every model below has been checked and fixes that problem:
${options.map((o, i) => `${i + 1}. ${o.name} | ${o.peak} dB peak | ${o.status === "current" ? "still sold" : o.status === "old" ? "discontinued or vintage" : "availability unknown"} | ${facts(kind, o.specs, 230)}`).join("\n")}

Choose the best 3, best first, from different brands where you can. Return fewer if fewer suit.
- Each must be a like-for-like swap: ${kind === "amp" ? "a stereo integrated amplifier with its own volume control. Skip power amplifiers, preamplifiers, AV receivers and headphone amplifiers." : "a passive pair of main left and right speakers. Skip center, surround, on-wall, in-wall and powered speakers."}
- ${budget ? `Their budget is ${budget}. Skip models you know usually sell well outside it.` : "They gave no budget, so stay near the price level of the gear they own."}
- ${includeOld ? "Discontinued and vintage models are fine." : "Skip models you know are discontinued."}
- Prefer models at least as good overall as the one being replaced${kind === "amp" ? ", with the inputs this system's sources need" : ", and of a similar size and style unless a different one clearly suits better"}.
- why: one sentence, under 25 words, saying why it suits this system.
- tradeoff: one sentence, under 20 words, giving an honest downside for this system.
Use only facts listed above. If a feature isn't listed, say it isn't listed, not that it's missing. Do not mention prices, how it sounds, peak levels or scores. Write plainly to "you".`;
}

function callClaude(text) {
  const body = JSON.stringify({
    model: "claude-sonnet-5-5",
    max_tokens: 2000,
    output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
    fallbacks: "default",
    messages: [{ role: "user", content: text }],
  });
  return new Promise((resolve, reject) => {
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
}

async function choose(kind, sys, link, options, components, budget, includeOld) {
  if (!options.length) return [];
  const parsed = JSON.parse(await callClaude(prompt(kind, sys, link, options, components, budget, includeOld)));
  if (parsed.error) throw new Error(parsed.error.message);
  if (parsed.stop_reason !== "end_turn") throw new Error("The advisor couldn't finish. Please try again.");
  const out = JSON.parse((parsed.content || []).filter(b => b.type === "text").map(b => b.text).join(""));
  const seen = new Set();
  return out.picks.filter(p => options[p.number - 1] && !seen.has(p.number) && seen.add(p.number)).slice(0, 3).map(p => {
    const { name, status, peak, gain, score } = options[p.number - 1];
    return { name, status, peak, gain, score, why: p.why.trim(), tradeoff: p.tradeoff.trim() };
  });
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return { statusCode: 405, headers, body: JSON.stringify({ error: "Method not allowed" }) };
  const reply = (statusCode, data) => ({ statusCode, headers, body: JSON.stringify(data) });
  try {
    const { mode, components, specsText, change, budget, includeOld, visit } = JSON.parse(event.body || "{}");
    const sys = readSystem({ mode, components, specsText });
    if (!sys) return reply(400, { error: "The advisor covers 2-Channel systems with one integrated amplifier and one pair of speakers." });
    const link = weakLink(sys.now);
    if (!link) return reply(400, { error: "Nothing here needs replacing." });
    const kinds = KINDS.filter(k => Array.isArray(change) && change.includes(k));
    if (!kinds.length) return reply(400, { error: "Choose what you're willing to change." });

    const lists = kinds.map(k => shortlist(k, sys, link, !!includeOld, brandOf));
    const rows = await loadRows(lists.flat().map(x => x.name), 5000);
    if (!rows) throw new Error("Couldn't reach the specs database. Please try again.");
    const picks = await Promise.all(kinds.map((k, i) =>
      choose(k, sys, link, check(k, sys, lists[i], rows, link), components.slice(0, 30), BUDGETS[budget] || "", !!includeOld)));

    const options = Object.fromEntries(kinds.map((k, i) => [k, picks[i]]).filter(([, p]) => p.length));
    const preferred = firstChoice(sys);
    const first = options[preferred] ? preferred : Object.keys(options)[0] || null;
    // Picks are logged without db_name, so Trends never counts them as gear someone owns.
    await logEvent(event, "advisor", Object.entries(options).flatMap(([k, p]) => p.map(x => ({ name: x.name, category: "pick-" + k }))), "result", visit);
    const { peak, impedance, sensitivity, score } = sys.now;
    return reply(200, { link, first, now: { peak, impedance, sensitivity, score, amp: sys.amp.name, speakers: sys.spk.name }, options });
  } catch (e) {
    return reply(500, { error: e.message });
  }
};
