import { ProviderAsset } from "@ryot-io/contract/modules/assets/schemas";
import type { ManifestText } from "@ryot-io/contract/modules/plugins/manifest-text";
import { PluginProviderOperation } from "@ryot-io/contract/modules/plugins/provider-inputs";
import { JsonValue } from "@ryot-io/contract/schema/json";
import type { AppChoice } from "@ryot-io/contract/schema/property-schema";
import { strictStruct } from "@ryot-io/contract/schema/utils";
import { LocalMessage } from "@ryot-io/i18n/message";
import { Effect, Schema, SchemaGetter, SchemaTransformation } from "@ryot-io/plugin-kit/effect";

import type { ScriptHost } from "./core/script-host";
import type { ExecutionMetadata, SandboxManifest } from "./core/script-manifest";
import { SANDBOX_SCRIPT_DEFINITION } from "./driver";

const trimmedNonEmptyString = Schema.Trim.pipe(Schema.check(Schema.isMinLength(1)));
const querySchema = Schema.Unknown.pipe(
	Schema.decodeTo(
		Schema.String,
		SchemaTransformation.transform<string, unknown>({
			encode: (value) => value,
			decode: (value) => (typeof value === "string" ? value.trim() : ""),
		}),
	),
);
const integerWithFallback = (fallback: number, maximum?: number) =>
	Schema.Unknown.pipe(
		Schema.decodeTo(
			Schema.Finite,
			SchemaTransformation.transform({
				decode: (value) => {
					const coerced = typeof value === "symbol" ? Number.NaN : Number(value);
					return Number.isFinite(coerced) &&
						coerced >= 1 &&
						(maximum === undefined || coerced <= maximum)
						? Math.floor(coerced)
						: fallback;
				},

				encode: (value) => value,
			}),
		),
	);

export const providerSearchInputSchema = strictStruct({
	options: Schema.optional(Schema.Record(Schema.String, JsonValue)),
	/** The searcher uses an app-store client: omit content the plugin's entity restrictions cover. */
	restricted: Schema.optional(Schema.Boolean).pipe(
		Schema.decodeTo(Schema.Boolean, {
			encode: SchemaGetter.required(),
			decode: SchemaGetter.withDefault(Effect.succeed(false)),
		}),
		Schema.withConstructorDefault(Effect.succeed(false)),
	),
	query: querySchema.pipe(
		(schema) =>
			Schema.optional(schema).pipe(
				Schema.decodeTo(Schema.toType(schema), {
					encode: SchemaGetter.required(),
					decode: SchemaGetter.withDefault(Effect.succeed("")),
				}),
			),
		Schema.withConstructorDefault(Effect.succeed("")),
	),
	page: integerWithFallback(1).pipe(
		(schema) =>
			Schema.optional(schema).pipe(
				Schema.decodeTo(Schema.toType(schema), {
					encode: SchemaGetter.required(),
					decode: SchemaGetter.withDefault(Effect.succeed(1)),
				}),
			),
		Schema.withConstructorDefault(Effect.succeed(1)),
	),
	pageSize: integerWithFallback(20, 100).pipe(
		(schema) =>
			Schema.optional(schema).pipe(
				Schema.decodeTo(Schema.toType(schema), {
					encode: SchemaGetter.required(),
					decode: SchemaGetter.withDefault(Effect.succeed(20)),
				}),
			),
		Schema.withConstructorDefault(Effect.succeed(20)),
	),
});

const providerSearchResultMetadataValueSchema = Schema.Union([
	Schema.Finite,
	trimmedNonEmptyString,
	strictStruct({ minutes: Schema.Finite }),
	LocalMessage,
]);
export const providerSearchResultItemSchema = strictStruct({
	title: trimmedNonEmptyString,
	externalId: trimmedNonEmptyString,
	imageUrl: Schema.optional(trimmedNonEmptyString),
	description: Schema.optional(trimmedNonEmptyString),
	metadata: Schema.optional(Schema.NonEmptyArray(providerSearchResultMetadataValueSchema)),
});
export const providerSearchResultSchema = strictStruct({
	items: Schema.Array(providerSearchResultItemSchema),
	details: Schema.optional(
		strictStruct({
			nextPage: Schema.NullOr(Schema.Finite),
			totalItems: Schema.optional(Schema.Finite),
		}),
	),
});
/** Search details for page `page` of `pageSize` results out of `totalItems`. */
export const searchPageDetails = (
	input: { readonly page: number; readonly pageSize: number },
	totalItems: number,
) => ({ totalItems, nextPage: input.page * input.pageSize < totalItems ? input.page + 1 : null });

export const providerSearchOptionsInputSchema = strictStruct({});
const providerSearchOptionsChoiceSchema = strictStruct({
	value: trimmedNonEmptyString,
	label: Schema.optional(trimmedNonEmptyString),
}) satisfies Schema.Codec<AppChoice>;
export const providerSearchOptionsResultSchema = strictStruct({
	sources: Schema.Record(Schema.String, Schema.Array(providerSearchOptionsChoiceSchema)),
});
export const providerDetailsInputSchema = strictStruct({
	externalId: trimmedNonEmptyString,
	level: Schema.optional(Schema.Literals(["base", "full"])),
});
export const providerDetailsRelatedEntitySchema = strictStruct({
	name: Schema.String,
	externalId: Schema.String,
	providerSlug: Schema.String,
	properties: Schema.optional(JsonValue),
	relationshipProperties: Schema.optional(JsonValue),
});
export const PROVIDER_CONTINUATION_MAX_BYTES = 4 * 1024;
const providerContinuationSchema = JsonValue.pipe(
	Schema.check(
		Schema.makeFilter(
			(value) =>
				new TextEncoder().encode(JSON.stringify(value)).byteLength <=
					PROVIDER_CONTINUATION_MAX_BYTES ||
				`Continuation must encode to at most ${PROVIDER_CONTINUATION_MAX_BYTES} bytes`,
		),
	),
);
export const providerInventoryCoverageSchema = Schema.Union([
	strictStruct({ status: Schema.Literal("complete") }),
	strictStruct({ status: Schema.Literal("more"), continuation: providerContinuationSchema }),
	strictStruct({ reason: trimmedNonEmptyString, status: Schema.Literal("source-limited") }),
]);
/** Coverage that continues at `nextOffset` of `total` items, or is complete without one. */
export const offsetCoverage = (page: {
	readonly total: null | number;
	readonly nextOffset: null | number;
}): Schema.Schema.Type<typeof providerInventoryCoverageSchema> =>
	page.nextOffset === null
		? { status: "complete" }
		: { status: "more", continuation: { total: page.total, offset: page.nextOffset } };

const offsetContinuationSchema = Schema.Struct({
	total: Schema.NullOr(Schema.Int),
	offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
}).check(
	Schema.makeFilter(
		({ total, offset }) => total === null || total >= offset || "Offset exceeds the total",
	),
);

/** Decodes a continuation written by `offsetCoverage`. */
export const decodeOffsetContinuation = Schema.decodeUnknownOption(offsetContinuationSchema);

export const providerDetailsRelatedEntityGroupSchema = strictStruct({
	relationshipSchemaSlug: Schema.String,
	coverage: providerInventoryCoverageSchema,
	direction: Schema.Literals(["incoming", "outgoing"]),
	entities: Schema.Array(providerDetailsRelatedEntitySchema),
	synchronization: Schema.Literals(["authoritative", "additive"]),
});
export const providerRelatedInputSchema = strictStruct({
	externalId: trimmedNonEmptyString,
	relationshipSchemaSlug: Schema.String,
	entitySchemaSlug: trimmedNonEmptyString,
	continuation: providerContinuationSchema,
	properties: Schema.Record(Schema.String, JsonValue),
	direction: Schema.Literals(["incoming", "outgoing"]),
});
export const providerRelatedResultSchema = strictStruct({
	coverage: providerInventoryCoverageSchema,
	entities: Schema.Array(providerDetailsRelatedEntitySchema),
});

const providerAssetsInputSchema = strictStruct({
	externalId: trimmedNonEmptyString,
	entitySchemaSlug: trimmedNonEmptyString,
	continuation: providerContinuationSchema,
	properties: Schema.Record(Schema.String, JsonValue),
});
export const providerAssetsResultSchema = strictStruct({
	assets: Schema.Array(ProviderAsset),
	coverage: providerInventoryCoverageSchema,
});
export type ProviderDetailsChildEntity = {
	readonly name: string;
	readonly externalId: string;
	readonly properties: JsonValue;
	readonly entitySchemaSlug: string;
	readonly assets?: undefined | readonly ProviderAsset[];
	readonly expectedChildEntitySchemaSlug?: string | undefined;
	readonly childEntities?: undefined | readonly ProviderDetailsChildEntity[];
};
export const providerDetailsChildEntitySchema: Schema.Codec<
	ProviderDetailsChildEntity,
	ProviderDetailsChildEntity
> = Schema.suspend(() =>
	strictStruct({
		name: Schema.String,
		properties: JsonValue,
		externalId: Schema.String,
		entitySchemaSlug: Schema.String,
		assets: Schema.optional(Schema.Array(ProviderAsset)),
		expectedChildEntitySchemaSlug: Schema.optional(Schema.String),
		childEntities: Schema.optional(Schema.Array(providerDetailsChildEntitySchema)),
	}),
).pipe(Schema.annotate({ identifier: "ProviderDetailsChildEntity" }));
export const providerDetailsResultSchema = strictStruct({
	name: Schema.String,
	properties: JsonValue,
	assets: Schema.optional(Schema.Array(ProviderAsset)),
	expectedChildEntitySchemaSlug: Schema.optional(Schema.String),
	childEntities: Schema.optional(Schema.Array(providerDetailsChildEntitySchema)),
	relatedEntityGroups: Schema.optional(Schema.Array(providerDetailsRelatedEntityGroupSchema)),
});
export const providerResolveInputSchema = strictStruct({
	value: trimmedNonEmptyString,
	identifierType: trimmedNonEmptyString,
});
export const providerResolveResultSchema = strictStruct({
	externalId: Schema.NullOr(Schema.String),
});
export const providerTranslateInputSchema = strictStruct({
	name: Schema.String,
	language: trimmedNonEmptyString,
	externalId: trimmedNonEmptyString,
	entitySchemaSlug: trimmedNonEmptyString,
	properties: Schema.Record(Schema.String, JsonValue),
});
export const providerTranslateResultSchema = strictStruct({
	name: Schema.optional(Schema.NullOr(Schema.String)),
	properties: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, JsonValue))),
});

export const providerOperationContracts = {
	search: { input: providerSearchInputSchema, output: providerSearchResultSchema },
	assets: { input: providerAssetsInputSchema, output: providerAssetsResultSchema },
	details: { input: providerDetailsInputSchema, output: providerDetailsResultSchema },
	related: { input: providerRelatedInputSchema, output: providerRelatedResultSchema },
	resolve: { input: providerResolveInputSchema, output: providerResolveResultSchema },
	translate: { input: providerTranslateInputSchema, output: providerTranslateResultSchema },
	"search-options": {
		input: providerSearchOptionsInputSchema,
		output: providerSearchOptionsResultSchema,
	},
} as const;

export type ProviderOperation = keyof typeof providerOperationContracts;
export type ProviderSearchInput = Schema.Schema.Type<typeof providerSearchInputSchema>;
export type ProviderSearchResult = Schema.Schema.Type<typeof providerSearchResultSchema>;
export type ProviderDetailsInput = Schema.Schema.Type<typeof providerDetailsInputSchema>;
export type ProviderRelatedInput = Schema.Schema.Type<typeof providerRelatedInputSchema>;
export type ProviderResolveInput = Schema.Schema.Type<typeof providerResolveInputSchema>;
export type ProviderDetailsResult = Schema.Schema.Type<typeof providerDetailsResultSchema>;
export type ProviderRelatedResult = Schema.Schema.Type<typeof providerRelatedResultSchema>;
export type ProviderResolveResult = Schema.Schema.Type<typeof providerResolveResultSchema>;
export type ProviderTranslateInput = Schema.Schema.Type<typeof providerTranslateInputSchema>;
export type ProviderTranslateResult = Schema.Schema.Type<typeof providerTranslateResultSchema>;
export type ProviderSearchResultItem = Schema.Schema.Type<typeof providerSearchResultItemSchema>;
export type ProviderSearchOptionsResult = Schema.Schema.Type<
	typeof providerSearchOptionsResultSchema
>;
export type ProviderDetailsRelatedEntity = Schema.Schema.Type<
	typeof providerDetailsRelatedEntitySchema
>;
export type ProviderDetailsRelatedEntityGroup = Schema.Schema.Type<
	typeof providerDetailsRelatedEntityGroupSchema
>;
/** The `run` of one provider operation, typed by that operation's standard contract. */
export type ProviderOperationRun<Operation extends ProviderOperation, Failure = unknown> = (
	input: ProviderContracts[Operation]["input"]["Type"],
	host: ScriptHost,
	execution: ExecutionMetadata,
) => Effect.Effect<ProviderContracts[Operation]["output"]["Type"], Failure>;

type ProviderContracts = typeof providerOperationContracts;

type ProviderOperationRuns = { readonly details: ProviderOperationRun<"details"> } & {
	readonly [Operation in Exclude<ProviderOperation, "details">]?: ProviderOperationRun<Operation>;
};

/** Types a provider operation's `run` outside its provider module, so several modules can share it. */
export const defineProviderOperation = <const Operation extends ProviderOperation, Failure>(
	_operation: Operation,
	run: ProviderOperationRun<Operation, Failure>,
) => run;

type ProviderManifest = Extract<SandboxManifest, { readonly kind: "provider" }>;

/**
 * One provider: its identity, the entity schema it populates, and a `run` for each operation it
 * supports. The kernel calls each operation with the input and output of its standard contract.
 */
export const defineProvider = <const Operations extends ProviderOperationRuns>(
	definition: Omit<ProviderManifest, "kind" | "name" | "providerOperations"> & {
		readonly name: ManifestText;
		readonly entitySchema: string;
		readonly operations: Operations;
		readonly information: { readonly source: string; readonly canonicalLanguage?: string };
	},
) => {
	const { name, operations, information, entitySchema, ...manifest } = definition;
	return {
		name,
		operations,
		information,
		entitySchema,
		definitionType: SANDBOX_SCRIPT_DEFINITION,
		manifest: {
			...manifest,
			name: manifest.slug,
			kind: "provider" as const,
			providerOperations: PluginProviderOperation.literals.filter((operation) =>
				Object.hasOwn(operations, operation),
			),
		},
	};
};
