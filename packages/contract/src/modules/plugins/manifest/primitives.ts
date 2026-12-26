import { Schema } from "effect";

export const pluginManifestSlug = Schema.String.pipe(
	Schema.check(
		Schema.makeFilter((value) =>
			/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(value) ? true : "Expected a plugin manifest slug",
		),
	),
);

const isPluginManifestSlug = Schema.is(pluginManifestSlug);

export const pluginManifestSlugKeys = Schema.makeFilter(
	(record: Readonly<Record<string, unknown>>) =>
		Object.keys(record).every(isPluginManifestSlug) ? true : "Expected plugin manifest slug keys",
);

export const positiveInt = Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0)));

export const sandboxManifestString = Schema.String.pipe(
	Schema.check(
		Schema.makeFilter((value) =>
			value.length > 0 && value === value.trim()
				? true
				: "Expected a non-empty string without surrounding whitespace",
		),
	),
);

export const safePositiveInteger = Schema.Finite.pipe(
	Schema.check(
		Schema.makeFilter((value) =>
			Number.isSafeInteger(value) && value > 0 ? true : "Expected a safe positive integer",
		),
	),
);

export const safeBatchMaxItems = safePositiveInteger.pipe(
	Schema.check(Schema.isLessThanOrEqualTo(1_000)),
);
