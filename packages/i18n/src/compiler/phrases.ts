const PHRASES = [
	"simply",
	"easily",
	"seamless(?:ly)?",
	"effortless(?:ly)?",
	"powerful(?:ly)?",
	"supercharge[sd]?",
	"unlock(?:s|ed|ing)?",
	"unleash(?:es|ed)?",
	"empower(?:s|ed|ing)?",
	"leverag(?:e|es|ed|ing)",
	"out\\s+of\\s+the\\s+box",
	"whether\\s+you're",
	"let's\\s+dive",
	"in\\s+this\\s+guide",
	"this\\s+page\\s+(?:covers|walks|extends)",
];

/** Filler and hype that app text, the docs and the website all leave out. */
export const fillerPhrase = new RegExp(String.raw`\b(?:${PHRASES.join("|")})\b`, "i");
