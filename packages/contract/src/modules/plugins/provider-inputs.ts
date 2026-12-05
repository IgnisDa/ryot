import { Schema } from "effect";

import { JsonValue } from "../../schema/json";

export const PluginProviderOperation = Schema.Literals([
	"details",
	"search",
	"search-options",
	"related",
	"assets",
	"resolve",
	"translate",
]);

export type PluginProviderOperation = Schema.Schema.Type<typeof PluginProviderOperation>;

export const providerOperationScriptSlug = (
	providerSlug: string,
	operation: PluginProviderOperation,
) => `${providerSlug}.${operation}`;

/** The first script slug that two installed scripts share, counting each provider operation's script. */
export const duplicateStoredScriptSlug = (
	scripts: ReadonlyArray<{
		readonly slug: string;
		readonly providerOperations?: ReadonlyArray<PluginProviderOperation>;
	}>,
) => {
	const seen = new Set<string>();
	for (const { slug, providerOperations = [] } of scripts) {
		for (const stored of [
			slug,
			...providerOperations.map((operation) => providerOperationScriptSlug(slug, operation)),
		]) {
			if (seen.has(stored)) {
				return stored;
			}
			seen.add(stored);
		}
	}
	return undefined;
};

/** What the kernel sends a provider script: the operation to run and that operation's input. */
export const ProviderOperationInvocation = Schema.Struct({
	input: JsonValue,
	operation: PluginProviderOperation,
});

export type ProviderOperationInvocation = Schema.Schema.Type<typeof ProviderOperationInvocation>;

const nonEmptyRecord = <Value extends Schema.Top>(value: Value) =>
	Schema.Record(Schema.NonEmptyString, value).pipe(
		Schema.check(Schema.makeFilter((inputs) => Object.keys(inputs).length > 0)),
	);

const ProviderEntityPropertyKeys = Schema.Array(Schema.NonEmptyString).pipe(
	Schema.check(Schema.makeFilter((keys) => new Set(keys).size === keys.length)),
);

export const ProviderEntityInputs = nonEmptyRecord(ProviderEntityPropertyKeys);

const ProviderRelatedGroup = Schema.Struct({
	relationshipSchemaSlug: Schema.NonEmptyString,
	direction: Schema.Literals(["incoming", "outgoing"]),
	synchronization: Schema.Literals(["authoritative", "additive"]),
});

/** Child entity schemas whose related groups a `related` script populates, with the properties that address each child. */
export const ProviderRelatedInputs = nonEmptyRecord(
	Schema.Struct({
		properties: ProviderEntityPropertyKeys,
		groups: Schema.NonEmptyArray(ProviderRelatedGroup).pipe(
			Schema.check(
				Schema.makeFilter(
					(groups) =>
						new Set(groups.map((group) => `${group.direction}:${group.relationshipSchemaSlug}`))
							.size === groups.length,
				),
			),
		),
	}),
);

export type ProviderRelatedInputs = typeof ProviderRelatedInputs.Type;
