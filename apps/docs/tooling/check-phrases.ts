import { Effect } from "effect";

const PHRASES = [
	/\bout\s+of\s+the\s+box\b/gi,
	/\bsimply\b/gi,
	/\beasily\b/gi,
	/\bthis\s+page\s+(?:covers|walks|extends)\b/gi,
	/\bin\s+this\s+guide\b/gi,
	/\bwhether\s+you're\b/gi,
	/\blet's\s+dive\b/gi,
	/\bseamless(?:ly)?\b/gi,
	/\beffortless(?:ly)?\b/gi,
	/\bsupercharge[sd]?\b/gi,
	/\bunleash(?:es|ed)?\b/gi,
	/\bempower(?:s|ed|ing)?\b/gi,
	/\bleverag(?:e|es|ed|ing)\b/gi,
];

/** Phrases a page may contain because it quotes them, keyed by path under `src/content`. */
const EXCEPTIONS: Readonly<Record<string, ReadonlyArray<string>>> = {
	"docs/plugins/authoring/copy-and-ui.md": ["simply", "easily", "This page covers"],
};

const FENCE = /^\s*(`{3,}|~{3,})/;
const INLINE_CODE = /(`+)[^`]*?\1/g;

export type PhraseViolation = { readonly line: number; readonly phrase: string };

/** Banned phrases in Markdown prose, outside fenced code blocks and inline code. */
export const phraseViolations = (
	content: string,
	allowed: ReadonlyArray<string> = [],
): ReadonlyArray<PhraseViolation> => {
	let fence: string | undefined;
	const prose = content
		.split("\n")
		.map((text) => {
			const marker = FENCE.exec(text)?.[1];
			if (marker !== undefined && (fence === undefined || marker.startsWith(fence))) {
				fence = fence === undefined ? marker : undefined;
				return "";
			}
			return fence === undefined ? text.replaceAll(INLINE_CODE, "") : "";
		})
		.join("\n");
	return PHRASES.flatMap((pattern) =>
		Array.from(prose.matchAll(pattern), (match) => ({
			index: match.index,
			phrase: match[0].replaceAll(/\s+/g, " "),
		})),
	)
		.filter(({ phrase }) => !allowed.some((entry) => entry.toLowerCase() === phrase.toLowerCase()))
		.sort((left, right) => left.index - right.index)
		.map(({ index, phrase }) => ({ phrase, line: prose.slice(0, index).split("\n").length }));
};

if (import.meta.main) {
	const root = new URL("../src/content/", import.meta.url).pathname;
	const files = [...new Bun.Glob("**/*.{md,mdx}").scanSync({ cwd: root })].sort();
	const failures = await Effect.runPromise(
		Effect.forEach(files, (file) =>
			Effect.map(
				Effect.promise(() => Bun.file(`${root}${file}`).text()),
				(content) =>
					phraseViolations(content, EXCEPTIONS[file]).map(
						({ line, phrase }) => `src/content/${file}:${line}: "${phrase}"`,
					),
			),
		),
	);
	const lines = failures.flat();
	if (lines.length > 0) {
		console.error(`Rewrite these phrases in plain words:\n${lines.join("\n")}`);
		process.exitCode = 1;
	}
}
