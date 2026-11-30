import { ProviderAsset } from "@ryot-app/contract/modules/assets/schemas";
import type { JsonValue } from "@ryot-app/contract/schema/json";
import type { AppChoice } from "@ryot-app/contract/schema/property-schema";
import {
	Effect,
	Schema,
	SchemaGetter,
	SchemaTransformation,
} from "@ryot-app/plugin-backend-sdk/effect";

import type { SandboxManifest } from "./core/script-manifest";
import { type GenericScriptDefinition, SANDBOX_SCRIPT_DEFINITION } from "./driver";
import { jsonValueSchema, strictStruct } from "./wire";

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

export type ProviderManifest = Extract<SandboxManifest, { readonly kind: "provider" }>;
export const providerSearchInputSchema = strictStruct({
	options: Schema.optional(Schema.Record(Schema.String, jsonValueSchema)),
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
]);
export const providerSearchResultItemSchema = strictStruct({
	title: trimmedNonEmptyString,
	externalId: trimmedNonEmptyString,
	imageUrl: Schema.optional(trimmedNonEmptyString),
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
	properties: Schema.optional(jsonValueSchema),
	relationshipProperties: Schema.optional(jsonValueSchema),
});
export const PROVIDER_CONTINUATION_MAX_BYTES = 4 * 1024;
const providerContinuationSchema = jsonValueSchema.pipe(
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
	direction: Schema.Literals(["incoming", "outgoing"]),
	properties: Schema.Record(Schema.String, jsonValueSchema),
});
export const providerRelatedResultSchema = strictStruct({
	coverage: providerInventoryCoverageSchema,
	entities: Schema.Array(providerDetailsRelatedEntitySchema),
});

const providerAssetsInputSchema = strictStruct({
	externalId: trimmedNonEmptyString,
	entitySchemaSlug: trimmedNonEmptyString,
	continuation: providerContinuationSchema,
	properties: Schema.Record(Schema.String, jsonValueSchema),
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
		externalId: Schema.String,
		properties: jsonValueSchema,
		entitySchemaSlug: Schema.String,
		assets: Schema.optional(Schema.Array(ProviderAsset)),
		expectedChildEntitySchemaSlug: Schema.optional(Schema.String),
		childEntities: Schema.optional(Schema.Array(providerDetailsChildEntitySchema)),
	}),
).pipe(Schema.annotate({ identifier: "ProviderDetailsChildEntity" }));
export const providerDetailsResultSchema = strictStruct({
	name: Schema.String,
	properties: jsonValueSchema,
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
	properties: Schema.Record(Schema.String, jsonValueSchema),
});
export const providerTranslateResultSchema = strictStruct({
	name: Schema.optional(Schema.NullOr(Schema.String)),
	properties: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, jsonValueSchema))),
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
export type ProviderDefinition<
	Manifest extends ProviderManifest,
	Operation extends ProviderOperation,
	Failure,
> = { readonly operation: Operation } & GenericScriptDefinition<
	Manifest,
	(typeof providerOperationContracts)[Operation]["input"],
	(typeof providerOperationContracts)[Operation]["output"],
	Failure
>;
export const defineProvider = <
	const Manifest extends ProviderManifest,
	const Operation extends ProviderOperation,
	Failure,
	Run extends ProviderDefinition<Manifest, Operation, Failure>["run"],
>(definition: {
	readonly run: Run;
	readonly manifest: Manifest;
	readonly operation: Operation;
}): { readonly run: Run } & Omit<
	ProviderDefinition<Manifest, Operation, Effect.Error<ReturnType<Run>>>,
	"run"
> => ({
	...definition,
	definitionType: SANDBOX_SCRIPT_DEFINITION,
	input: providerOperationContracts[definition.operation].input,
	output: providerOperationContracts[definition.operation].output,
});
