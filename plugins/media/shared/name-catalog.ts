const catalogNameText = (value: string) => value.normalize("NFC").trim().replaceAll(/\s+/gu, " ");

/** Unicode NFC, trimmed, whitespace collapsed and lowercase: the identity of a catalog name. */
const catalogNameKey = (value: string) => catalogNameText(value).toLowerCase();

/** Known display names and the aliases that resolve to them, matched by `catalogNameKey`. */
export const nameCatalog = (input: {
	readonly names: readonly string[];
	readonly aliases: ReadonlyArray<readonly [alias: string, name: string]>;
}) => {
	const names = new Map(input.names.map((name) => [catalogNameKey(name), name]));
	const aliases = new Map(
		input.aliases.map(([alias, name]) => [catalogNameKey(alias), catalogNameKey(name)]),
	);
	return {
		entries: input.names.map((name) => ({ name, key: catalogNameKey(name) })),
		resolve: (value: string) => {
			const text = catalogNameText(value);
			if (text.length === 0) {
				return null;
			}
			const key = aliases.get(text.toLowerCase()) ?? text.toLowerCase();
			return { key, text, name: names.get(key) };
		},
	};
};
