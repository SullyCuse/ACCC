const https = require("https");
const { modeLine, HEADROOM_RULE } = require("./_lib/system-mode");
const { compareGain } = require("./analyze-summary");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return { statusCode: 405, body: "Method not allowed" };

  const headers = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
  };

  try {
    const { mode, components, connections, specsText } = JSON.parse(event.body);
    const typeLabels = {
      amp:"Integrated Amplifier",poweramp:"Power Amplifier",avr:"AV Receiver",headamp:"Headphone Amplifier",subwoofer:"Subwoofer",tuner:"Tuner",tv:"TV",computer:"Computer / Tablet / Phone",preamp:"Preamplifier",speakers:"Speakers",dac:"DAC",
      turntable:"Turntable",tonearm:"Tonearm",cartridge:"Cartridge",
      phonopre:"Phono Preamp",streamer:"Streamer",cdplayer:"CD / Blu-ray Player",cassettedeck:"Cassette Deck",recorder:"Recorder",
      cables:"Cables",headphones:"Headphones",other:"Other"
    };
    const componentList = components.map(c=>`- [${typeLabels[c.type]||c.type}] ${c.name}`).join("\n");
    // Low/High Gain comparisons worked out in code; the model got them backwards on its own.
    const gainLines = compareGain(specsText);
    const gainRule = gainLines.length ? ` The noise and distortion figures of the gain settings have already been compared:
${gainLines.join("\n")}
If a bullet compares the gain settings on noise, SNR, THD or IMD, copy the quoted sentence for one mode exactly as its second sentence, and write nothing else about how they compare.` : "";
    // Analyze connections in parallel batches of at most CHAIN_BATCH. One call for an
    // 18-component / 20-connection system took ~19-23 s, the slowest analyzer step.
    const CHAIN_BATCH = 5;
    const analyze = async (batch) => {
      const connectionList = batch.length > 0
        ? batch.map(c=>`- ${c.fromName} → ${c.toName} via ${c.type}`).join("\n")
        : "Not specified";

      const prompt = `Audio engineer. Analyze each connection in this signal chain using the EXACT confirmed specs below — do not substitute your own spec values. Never refuse. Complete all connections.

CONFIRMED SPECS:
${specsText || componentList}${modeLine(mode, components)}

Connections to analyze:
${connectionList}

Output EXACTLY — one bullet per connection:

SIGNAL CHAIN ANALYSIS
- [From] → [To] via [type]: [impedance/voltage figures from confirmed specs above, match assessment]
- [repeat for every connection]

Each bullet is exactly two sentences, at most 50 words in all: first the key figures (note any missing spec in a few words inside this sentence), then a short verdict. No third sentence, no general advice. When comparing figures, lower THD, IMD and noise are better and higher SNR is better. Check which way each figure points before calling a setting better, and if a setting you recommend is worse on a figure, say so as a trade-off.${HEADROOM_RULE}${gainRule}`;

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
        }, res => {
          let d = "";
          res.setEncoding("utf8");
          res.on("data", c => d += c);
          res.on("end", () => resolve(d));
        });
        req.on("error", reject);
        req.write(body);
        req.end();
      });

      const parsed = JSON.parse(raw);
      if (parsed.error) throw new Error(parsed.error.message);
      if (parsed.stop_reason === "refusal") throw new Error("The AI declined to analyze this chain. Please try again.");
      const text = (parsed.content || []).filter(b => b.type === "text").map(b => b.text).join("");
      return { text, truncated: parsed.stop_reason === "max_tokens" };
    };

    // Spread evenly (e.g. 20 -> 5/5/5/5, 7 -> 4/3) so no batch is much slower than the rest.
    const all = Array.isArray(connections) ? connections : [];
    const n = Math.max(1, Math.ceil(all.length / CHAIN_BATCH)), size = Math.max(1, Math.ceil(all.length / n));
    const batches = [];
    for (let i = 0; i < all.length; i += size) batches.push(all.slice(i, i + size));
    if (batches.length === 0) batches.push([]);
    const results = await Promise.all(batches.map(analyze));
    // Each batch writes its own SIGNAL CHAIN ANALYSIS header; keep one.
    const text = "SIGNAL CHAIN ANALYSIS\n" + results
      .map(r => r.text.replace(/^[#*\s]*SIGNAL CHAIN ANALYSIS[*\s:]*$/gim, "").trim())
      .join("\n");
    // The quotation marks in the prompt make the model copy the whole sentence; drop them here.
    const unquoted = gainLines.reduce((t, l) => { const q = l.slice(l.indexOf('"')); return t.split(q).join(q.slice(1, -1)); }, text);
    // truncated: thinking + text hit max_tokens in any batch, so the page can say the section was cut off
    return { statusCode: 200, headers, body: JSON.stringify({ text: unquoted, truncated: results.some(r => r.truncated) }) };
  } catch (e) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: e.message }) };
  }
};
