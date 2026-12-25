// The analyzer's 2-Channel / Home Theater switch and speaker positions.
// Keep POSITIONS in sync with the one in index.html.
const POSITIONS = { front: "Front", center: "Center", surround: "Surround", height: "Height" };

// One line for the analysis prompts saying which setup is being analyzed.
// Empty for requests without a mode (a page loaded before the switch existed).
function modeLine(mode, components) {
  if (mode === "stereo") return "\n\nThis is being analyzed as a 2-channel stereo system.";
  if (mode !== "theater") return "";
  const placed = components.filter(c => c.type === "speakers" && Object.hasOwn(POSITIONS, c.pos)).map(c => `${c.name} = ${POSITIONS[c.pos]}`);
  return "\n\nThis is being analyzed as a home theater system." + (placed.length ? ` Speaker positions (one entry can be a left and right pair): ${placed.join("; ")}.` : "");
}

// Shared by analyze-chain and analyze-summary. Without it the model called every
// amplifier above the speakers' recommended power a mismatch that could damage them.
const HEADROOM_RULE = ` An amplifier rated above the speakers' recommended or continuous power is clean headroom, which is a benefit: call it headroom, never a mismatch, concern or risk, and do not tell the user to limit the volume. If its 8 Ω power is more than twice the speakers' highest rated figure, you may add one short clause: turn it down if the speakers sound strained. An amplifier with too little power is still an issue.`;

module.exports = { HEADROOM_RULE, POSITIONS, modeLine };
