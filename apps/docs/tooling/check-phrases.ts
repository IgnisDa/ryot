import { fillerPhrase } from "@ryot-io/i18n/compiler/phrases";
import { Effect } from "effect";

const PHRASES = new RegExp(fillerPhrase, "gi");

const EXCEPTIONS: Readonly<Record<string, ReadonlyArray<string>>> = {
	"docs/plugins/authoring/copy-and-ui.md": [
		"simply",
		"easily",
		"unlock",
		"seamless",
		"powerful",
		"supercharge",
		"This page covers",
	],
};

const FENCE = /^\s*(`{3,}|~{3,})/;
const INLINE_CODE = /(`+)[^`]*?\1/g;

export type PhraseViolation = { readonly line: number; readonly phrase: string };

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
	return Array.from(prose.matchAll(PHRASES), (match) => ({
		index: match.index,
		phrase: match[0].replaceAll(/\s+/g, " "),
	}))
		.filter(({ phrase }) => !allowed.some((entry) => entry.toLowerCase() === phrase.toLowerCase()))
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
