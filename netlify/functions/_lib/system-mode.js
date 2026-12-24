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

module.exports = { POSITIONS, modeLine };
