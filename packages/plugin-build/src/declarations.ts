import {
	AuthoredPluginManifest,
	DERIVED_MANIFEST_KEYS,
	PluginEntityFold,
	PluginHook,
	PluginImportSource,
	PluginIntegrationProvider,
	PluginOperationJsonSchema,
	PluginOperationPublic,
	PluginProvider,
	PluginScriptQuery,
} from "@ryot-io/contract/modules/plugins/manifest";
import { PluginScriptQueryResult } from "@ryot-io/contract/modules/plugins/query-rows";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { declareFolds } from "@ryot-io/definitions/plugin-folds";
import { Effect, Schema } from "effect";

import { buildError, pluginBuildFailure } from "./diagnostics";

const Identity = { slug: Schema.String, name: Schema.String };

const Declarations = Schema.optional(Schema.Array(Schema.Record(Schema.String, JsonValue)));

/** The JSON `declarationFragment` returns for a definition. */
const DefinitionFragment = Schema.Union([
	Schema.Struct({
		...Identity,
		kind: Schema.Literal("operation"),
		public: Schema.optional(PluginOperationPublic),
		input: Schema.optional(PluginOperationJsonSchema),
		output: Schema.optional(PluginOperationJsonSchema),
	}),
	Schema.Struct({
		...Identity,
		title: JsonValue,
		parameters: JsonValue,
		description: JsonValue,
		kind: Schema.Literal("query"),
		entitlement: Schema.optional(JsonValue),
		result: Schema.Record(Schema.String, PluginOperationJsonSchema),
	}),
	Schema.Struct({
		...Identity,
		kind: Schema.Literal("fold"),
		rollups: PluginEntityFold.fields.rollups,
		events: PluginEntityFold.fields.eventSchemaSlugs,
		subject: Schema.Record(Schema.String, PluginEntityFold.fields.entityProperties),
	}),
	Schema.Struct({
		...Identity,
		importSources: Declarations,
		kind: Schema.Literal("workflow"),
		integrationProviders: Declarations,
	}),
	Schema.Struct({
		...Identity,
		retry: Schema.optional(JsonValue),
		integrationProviders: Declarations,
		kind: Schema.Literal("automation"),
		trigger: Schema.Record(Schema.String, JsonValue),
		automationType: Schema.Literals(["automation", "policy"]),
	}),
	Schema.Struct({
		name: JsonValue,
		slug: Schema.String,
		information: JsonValue,
		entitySchema: JsonValue,
		kind: Schema.Literal("provider"),
	}),
]);

type Definition = Schema.Schema.Type<typeof DefinitionFragment>;

const ManifestFragment = Schema.Struct({
	kind: Schema.Literal("manifest"),
	manifest: Schema.Record(Schema.String, Schema.Unknown).pipe(
		Schema.check(
			Schema.makeFilter((manifest) => {
				const derived = DERIVED_MANIFEST_KEYS.filter((key) => Object.hasOwn(manifest, key));
				return (
					derived.length === 0 ||
					`The authored manifest declares ${derived.join(", ")}, which plugin build derives from definitions`
				);
			}),
		),
		Schema.decodeTo(AuthoredPluginManifest),
	),
});

const declareError = (code: string, message: string, file: string) =>
	pluginBuildFailure([buildError("declare", code, message, file)]);

/** Decodes the declaration of `manifest/plugin.ts`: the strict authored manifest. */
const decodeAuthoredManifest = (fragment: unknown, entry: string) =>
	Schema.decodeUnknownEffect(ManifestFragment)(fragment).pipe(
		Effect.mapBoth({
			onSuccess: ({ manifest }) => manifest,
			onFailure: (error) =>
				declareError("invalid-manifest", `Invalid plugin manifest: ${String(error)}`, entry),
		}),
	);

/** Decodes an entry the build derives from `entry`, naming the definition when it is invalid. */
const declaration = <S extends Schema.Top>(
	schema: S,
	entry: string,
	value: unknown,
	label = entry,
) =>
	Schema.decodeUnknownEffect(schema)(value).pipe(
		Effect.mapError((error) =>
			declareError(
				"invalid-declaration",
				`Invalid declaration in ${label}: ${String(error)}`,
				entry,
			),
		),
	);

const operationOf = (entry: string, definition: Definition) => {
	if (definition.kind !== "operation" || definition.public === undefined) {
		return Effect.succeed([]);
	}
	const { input, output } = definition;
	return input === undefined || output === undefined
		? Effect.fail(
				declareError(
					"invalid-declaration",
					`Operation ${definition.slug} in ${entry} has no JSON schema`,
					entry,
				),
			)
		: Effect.succeed([
				{ ...definition.public, input, output, slug: definition.slug, scriptSlug: definition.slug },
			]);
};

const queryOf = (entry: string, definition: Definition) => {
	if (definition.kind !== "query") {
		return Effect.succeed([]);
	}
	const { slug, name: _name, kind: _kind, ...declared } = definition;
	return Schema.decodeEffect(PluginScriptQueryResult)(declared.result).pipe(
		Effect.mapError((error) =>
			declareError(
				"invalid-query-result",
				`Query ${slug} in ${entry} declares rows whose JSON schema does not convert back to a schema: ${String(error)}`,
				entry,
			),
		),
		Effect.andThen(
			declaration(PluginScriptQuery, entry, { ...declared, kind: "script", scriptSlug: slug }),
		),
		Effect.map((query) => [{ entry, query, name: slug }]),
	);
};

const hookOf = (entry: string, definition: Definition) => {
	if (definition.kind !== "automation") {
		return Effect.succeed([]);
	}
	const { slug, name, automationType } = definition;
	return declaration(PluginHook, entry, {
		...definition.trigger,
		slug,
		name,
		scriptSlug: slug,
		stage: automationType === "policy" ? "before" : "after",
		...(definition.retry === undefined ? {} : { retry: definition.retry }),
	}).pipe(Effect.map((hook) => [hook]));
};

const integrationProvidersOf = (entry: string, definition: Definition) => {
	if (definition.kind !== "workflow" && definition.kind !== "automation") {
		return Effect.succeed([]);
	}
	const { slug, kind } = definition;
	return Effect.forEach(definition.integrationProviders ?? [], (provider) =>
		declaration(
			PluginIntegrationProvider,
			entry,
			kind === "workflow" ? { ...provider, scriptSlug: slug } : { ...provider, lot: "push" },
		),
	);
};

/**
 * The declared manifest: the authored manifest (the declaration of `manifest/plugin.ts`) with the
 * entries its definitions declare: operations that declare `public`, queries by their slug,
 * providers, the hooks of automations and policies, workflows with the import sources and
 * integration providers they run, and each fold's declaration on its subjects' entity schemas. A
 * definition whose entry is one of `scripts` must declare that script's slug, and a query's slug
 * cannot name an authored query.
 */
export const assembleDeclaredManifest = Effect.fn("assembleDeclaredManifest")(function* (
	manifest: { readonly entry: string; readonly fragment: unknown },
	fragments: ReadonlyArray<{ readonly entry: string; readonly fragment: unknown }>,
	scripts: ReadonlyArray<{ readonly slug: string; readonly entry: string }>,
) {
	const authored = yield* decodeAuthoredManifest(manifest.fragment, manifest.entry);
	const slugs = new Map(scripts.map(({ slug, entry }) => [entry, slug]));
	const definitions = yield* Effect.forEach(fragments, ({ entry, fragment }) =>
		Schema.decodeUnknownEffect(DefinitionFragment)(fragment).pipe(
			Effect.mapError((error) =>
				declareError(
					"invalid-definition",
					`Invalid definition in ${entry}: ${String(error)}`,
					entry,
				),
			),
			Effect.filterOrFail(
				(definition) => !slugs.has(entry) || definition.slug === slugs.get(entry),
				(definition) =>
					declareError(
						"slug-mismatch",
						`The definition in ${entry} declares slug ${slugs.get(entry)} but runs as ${definition.slug}`,
						entry,
					),
			),
			Effect.map((definition) => ({ entry, definition })),
		),
	);
	const derive = <A, E>(
		select: (entry: string, definition: Definition) => Effect.Effect<ReadonlyArray<A>, E>,
	) =>
		Effect.forEach(definitions, ({ entry, definition }) => select(entry, definition)).pipe(
			Effect.map((declared) => declared.flat()),
		);
	const workflows = definitions.flatMap(({ entry, definition }) =>
		definition.kind === "workflow" ? [{ entry, definition }] : [],
	);
	const importSources = yield* Effect.forEach(
		workflows.flatMap(({ entry, definition: { slug, importSources: sources = [] } }) =>
			sources.map((source) => ({ entry, source: { ...source, workflowSlug: slug } })),
		),
		({ entry, source }) =>
			declaration(PluginImportSource, entry, source, `the workflow ${source.workflowSlug}`),
	);
	const providers = yield* derive((entry, definition) =>
		definition.kind === "provider"
			? declaration(PluginProvider, entry, {
					name: definition.name,
					slug: definition.slug,
					information: definition.information,
					rootEntitySchemaSlug: definition.entitySchema,
				}).pipe(Effect.map((provider) => [provider]))
			: Effect.succeed([]),
	);
	const entitySchemas = yield* Effect.try({
		catch: (error) =>
			declareError(
				"invalid-fold",
				error instanceof Error ? error.message : String(error),
				manifest.entry,
			),
		try: () =>
			declareFolds(
				authored.entitySchemas,
				definitions.flatMap(({ definition }) =>
					definition.kind === "fold"
						? [{ ...definition, manifest: { slug: definition.slug } }]
						: [],
				),
			),
	});
	const derivedQueries = yield* derive(queryOf);
	const conflict = derivedQueries.find(({ name }) => Object.hasOwn(authored.queries ?? {}, name));
	if (conflict !== undefined) {
		return yield* declareError(
			"query-name-conflict",
			`The query ${conflict.name} in ${conflict.entry} has the name of a query the manifest declares`,
			conflict.entry,
		);
	}
	const queries = {
		...authored.queries,
		...Object.fromEntries(derivedQueries.map(({ name, query }) => [name, query])),
	};
	return {
		...authored,
		providers,
		importSources,
		entitySchemas,
		...(Object.keys(queries).length === 0 ? {} : { queries }),
		hooks: yield* derive(hookOf),
		operations: yield* derive(operationOf),
		integrationProviders: yield* derive(integrationProvidersOf),
		workflows: workflows.map(({ definition: { slug } }) => ({ slug, scriptSlug: slug })),
	};
});

export type DeclaredPluginManifest = Effect.Success<ReturnType<typeof assembleDeclaredManifest>>;
