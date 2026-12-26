import type { CatalogDiagnostic, CompiledCatalog, CompiledMessage } from "../catalog";
import { fillerPhrase } from "./phrases";

const COPY_RULES = [
	{ rule: "could-not", pattern: /\bcould not\b/i, detail: `Write "Couldn't …"` },
	{ pattern: /’/, rule: "curly-apostrophe", detail: "Write the apostrophe '" },
	{
		rule: "contraction",
		detail: `Write "can't", "isn't" or "haven't"`,
		pattern: /\b(?:cannot|(?:can|do|does|did|is|are|was|were|has|have|will|would|should) not)\b/i,
	},
	{ rule: "unable-to", pattern: /\bunable to\b/i, detail: `Write "Couldn't …"` },
	{ rule: "please", pattern: /\bplease\b/i, detail: `Leave out "Please"` },
	{ pattern: /\.\.\./, rule: "three-dots", detail: `Write the ellipsis character "…"` },
	{ rule: "timezone", pattern: /\btimezones?\b/i, detail: `Write "time zone"` },
	{ rule: "login", pattern: /\blog-?ins?\b|\blog in\b/i, detail: `Write "sign in" or "sign-in"` },
	{ rule: "entity", pattern: /\bentit(?:y|ies)\b/i, detail: `Write "item" or the plugin's noun` },
	{ pattern: /\bPRO\b/, rule: "all-caps-pro", detail: `Write "Ryot Pro" or "Pro"` },
	{ rule: "emoji", detail: "Leave out emoji", pattern: /\p{Extended_Pictographic}/u },
	{ pattern: /!/, rule: "exclamation", detail: "Leave out exclamation marks" },
	{ rule: "filler", pattern: fillerPhrase, detail: "Leave out filler and hype; say what happens" },
] as const;

const REPEATS_LABEL = "repeats-label" as const;

export type CopyRule = typeof REPEATS_LABEL | (typeof COPY_RULES)[number]["rule"];

export const COPY_RULE_IDS = [REPEATS_LABEL, ...COPY_RULES.map(({ rule }) => rule)] as const;

const HINT_KEY = /^(.+)[.-](?:body|description|detail|hint|note|subtitle)$/;
const LABEL_SUFFIXES = ["", ".title", ".label", ".name", "-title", "-label"];

/** Words that add nothing to a label they stand beside, such as "Add an" before its noun. */
const EMPTY_WORDS = new Set(
	"a an the this that these those it its you your is are was be will can to of in on for from with by at and or as here there when then add choose select enter set edit change show view see use try again".split(
		" ",
	),
);

const literalText = (message: CompiledMessage): ReadonlyArray<string> =>
	message.flatMap((element) => {
		if (element.type === 0) {
			return [element.value];
		}
		if (element.type === 5 || element.type === 6) {
			return Object.values(element.options).flatMap(literalText);
		}
		return [];
	});

const contentWords = (message: CompiledMessage) =>
	new Set(
		(
			literalText(message)
				.join(" ")
				.toLowerCase()
				.match(/[\p{L}\p{N}]+/gu) ?? []
		)
			.filter((word) => !EMPTY_WORDS.has(word))
			.map((word) => word.replace(/(?:ing|ed|es|s|e)$/, "")),
	);

const repeatsLabel = (catalog: CompiledCatalog, key: string, message: CompiledMessage) => {
	const base = HINT_KEY.exec(key)?.[1];
	const label = LABEL_SUFFIXES.map((suffix) => catalog[`${base}${suffix}`]).find(
		(candidate) => candidate !== undefined,
	);
	if (base === undefined || label === undefined) {
		return false;
	}
	const hint = contentWords(message);
	return hint.size > 0 && hint.isSubsetOf(contentWords(label));
};

/**
 * Source-locale copy rules over literal message text, so ICU syntax and argument names never
 * match. A hint that adds no word to the label its key belongs to is only a warning. A key's
 * `copyExceptions` waives the rules it names and may name only rules it breaks.
 */
export const copyDiagnostics = (
	file: string,
	catalog: CompiledCatalog,
	exceptions: ReadonlyMap<string, ReadonlyArray<CopyRule>>,
): ReadonlyArray<CatalogDiagnostic> =>
	Object.entries(catalog).flatMap(([key, message]) => {
		const text = literalText(message);
		const allowed = exceptions.get(key) ?? [];
		const results = [
			{
				rule: REPEATS_LABEL,
				severity: "warning" as const,
				broken: repeatsLabel(catalog, key, message),
				detail: "Say something the label or title doesn't, or leave this out",
			},
			...COPY_RULES.map(({ rule, detail, pattern }) => ({
				rule,
				detail,
				severity: "error" as const,
				broken: text.some((part) => pattern.test(part)),
			})),
		];
		return results.flatMap(({ rule, broken, detail, severity }): CatalogDiagnostic[] => {
			if (broken && !allowed.includes(rule)) {
				return [{ key, file, severity, code: "copy-rule", detail: `${rule}: ${detail}` }];
			}
			if (!broken && allowed.includes(rule)) {
				return [
					{
						key,
						file,
						severity: "error",
						code: "unused-copy-exception",
						detail: `The message does not break "${rule}"`,
					},
				];
			}
			return [];
		});
	});
