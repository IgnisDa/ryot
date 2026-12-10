import type { CatalogDiagnostic, CompiledCatalog, CompiledMessage } from "../catalog";

const COPY_RULES = [
	{ rule: "could-not", pattern: /\bcould not\b/i, detail: `Write "Couldn't …"` },
	{ rule: "unable-to", pattern: /\bunable to\b/i, detail: `Write "Couldn't …"` },
	{ rule: "please", pattern: /\bplease\b/i, detail: `Leave out "Please"` },
	{ pattern: /\.\.\./, rule: "three-dots", detail: `Write the ellipsis character "…"` },
	{ rule: "timezone", pattern: /\btimezones?\b/i, detail: `Write "time zone"` },
	{ rule: "login", pattern: /\blog-?ins?\b|\blog in\b/i, detail: `Write "sign in" or "sign-in"` },
	{ rule: "entity", pattern: /\bentit(?:y|ies)\b/i, detail: `Write "item" or the plugin's noun` },
	{ pattern: /\bPRO\b/, rule: "all-caps-pro", detail: `Write "Ryot Pro" or "Pro"` },
	{ rule: "emoji", detail: "Leave out emoji", pattern: /\p{Extended_Pictographic}/u },
	{ pattern: /!/, rule: "exclamation", detail: "Leave out exclamation marks" },
] as const;

export type CopyRule = (typeof COPY_RULES)[number]["rule"];

export const COPY_RULE_IDS = COPY_RULES.map(({ rule }) => rule);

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

/**
 * Source-locale copy rules over literal message text, so ICU syntax and argument names never
 * match. A key's `copyExceptions` waives the rules it names and may name only rules it breaks.
 */
export const copyDiagnostics = (
	file: string,
	catalog: CompiledCatalog,
	exceptions: ReadonlyMap<string, ReadonlyArray<CopyRule>>,
): ReadonlyArray<CatalogDiagnostic> =>
	Object.entries(catalog).flatMap(([key, message]) => {
		const text = literalText(message);
		const allowed = exceptions.get(key) ?? [];
		return COPY_RULES.flatMap(({ rule, detail, pattern }): ReadonlyArray<CatalogDiagnostic> => {
			const broken = text.some((part) => pattern.test(part));
			if (broken && !allowed.includes(rule)) {
				return [{ key, file, severity: "error", code: "copy-rule", detail: `${rule}: ${detail}` }];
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
