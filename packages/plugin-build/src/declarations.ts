import { AuthoredPluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import {
	type PluginClientEntry,
	PluginClientSource,
} from "@ryot-io/contract/modules/plugins/manifest/client";
import { DERIVED_MANIFEST_KEYS } from "@ryot-io/contract/modules/plugins/manifest/fields";
import { PluginFoldDeclaration } from "@ryot-io/contract/modules/plugins/manifest/folds";
import { PluginHook } from "@ryot-io/contract/modules/plugins/manifest/hooks";
import { PluginImportSource } from "@ryot-io/contract/modules/plugins/manifest/import-sources";
import { PluginIntegrationProvider } from "@ryot-io/contract/modules/plugins/manifest/integrations";
import { PluginScriptQuery } from "@ryot-io/contract/modules/plugins/manifest/queries";
import {
	PluginOperationJsonSchema,
	PluginOperationPublic,
	PluginProvider,
} from "@ryot-io/contract/modules/plugins/manifest/scripts";
import { isPluginRoutePath } from "@ryot-io/contract/modules/plugins/navigation";
import { PluginScriptQueryResult } from "@ryot-io/contract/modules/plugins/query-rows";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { Effect, Schema } from "effect";

import { buildError, pluginBuildFailure } from "./diagnostics";

const Identity = { slug: Schema.String, name: Schema.String };

const Declarations = Schema.optional(Schema.Array(Schema.Record(Schema.String, JsonValue)));

/** The JSON `declarationFragment` returns for a definition. */
const DefinitionFragment = Schema.Union([
	Schema.Struct({
		...Identity,
		kind: Schema.Literal("operation"),
		packageId: Schema.optional(PluginPackageId),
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
	Schema.Struct({ ...Identity, kind: Schema.Literal("page-recognition") }),
	Schema.Struct({ ...Identity, ...PluginFoldDeclaration.fields, kind: Schema.Literal("fold") }),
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
	),
});

const declareError = (code: string, message: string, file: string) =>
	pluginBuildFailure([buildError("declare", code, message, file)]);

const invalidManifest = (entry: string, reason: unknown) =>
	declareError("invalid-manifest", `Invalid plugin manifest: ${String(reason)}`, entry);

const routePattern = (path: string) => {
	if (!isPluginRoutePath(path) || path.includes("//") || (path !== "/" && path.endsWith("/"))) {
		return null;
	}
	const segments = path.split("/");
	const params = segments.filter((segment) => segment.startsWith("$"));
	if (
		params.some((param) => !/^\$[a-zA-Z_][a-zA-Z\d_]*$/.test(param) || param === "$__proto__") ||
		new Set(params).size !== params.length
	) {
		return null;
	}
	return segments.map((segment) => (segment.startsWith("$") ? "$" : segment)).join("/");
};

const deriveClient = Effect.fnUntraced(function* (source: unknown, entry: string) {
	const { exports, ...client } = yield* Schema.decodeUnknownEffect(PluginClientSource)(source).pipe(
		Effect.mapError((error) => invalidManifest(entry, error)),
	);
	const pages = new Map<string, string>();
	const patterns = new Set<string>();
	const publicExports = new Map<string, NonNullable<PluginClientEntry["exports"]>[string]>();
	const home = new Map<string, NonNullable<PluginClientEntry["homeSections"]>[string]>();
	const analytics = new Map<string, NonNullable<PluginClientEntry["analyticsSections"]>[string]>();
	for (const [exportName, declaration] of Object.entries(exports)) {
		if (declaration.kind === "page") {
			const { routes = [], ...publicExport } = declaration;
			for (const path of routes) {
				const pattern = routePattern(path);
				if (pattern === null) {
					return yield* invalidManifest(entry, `Invalid route "${path}" on ${exportName}`);
				}
				if (patterns.has(pattern)) {
					return yield* invalidManifest(entry, `Duplicate route "${path}" on ${exportName}`);
				}
				patterns.add(pattern);
				pages.set(path, exportName);
			}
			publicExports.set(exportName, publicExport);
		} else if (declaration.kind === "home-section" || declaration.kind === "analytics-section") {
			const { sections, ...publicExport } = declaration;
			const slot = declaration.kind === "home-section" ? home : analytics;
			for (const [slug, section] of Object.entries(sections ?? {})) {
				if (slot.has(slug)) {
					return yield* invalidManifest(entry, `Duplicate ${declaration.kind} placement ${slug}`);
				}
				slot.set(slug, { ...section, exportName });
			}
			publicExports.set(exportName, publicExport);
		} else {
			publicExports.set(exportName, declaration);
		}
	}
	return {
		...client,
		exports: Object.fromEntries(publicExports),
		...(pages.size === 0 ? {} : { routes: Object.fromEntries(pages) }),
		...(home.size === 0 ? {} : { homeSections: Object.fromEntries(home) }),
		...(analytics.size === 0 ? {} : { analyticsSections: Object.fromEntries(analytics) }),
	};
});

const decodeAuthoredManifest = Effect.fnUntraced(function* (fragment: unknown, entry: string) {
	const { manifest } = yield* Schema.decodeUnknownEffect(ManifestFragment)(fragment).pipe(
		Effect.mapError((error) => invalidManifest(entry, error)),
	);
	const normalized = Object.hasOwn(manifest, "client")
		? { ...manifest, client: yield* deriveClient(manifest["client"], entry) }
		: manifest;
	return yield* Schema.decodeUnknownEffect(AuthoredPluginManifest)(normalized).pipe(
		Effect.mapError((error) => invalidManifest(entry, error)),
	);
});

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

const operationOf = (entry: string, definition: Definition, packageId: PluginPackageId) => {
	if (definition.kind !== "operation" || definition.public === undefined) {
		return Effect.succeed([]);
	}
	if (definition.packageId !== packageId) {
		return Effect.fail(
			declareError(
				"operation-package-mismatch",
				`The contract for operation ${definition.slug} in ${entry} must declare package ${packageId}, found ${definition.packageId ?? "no package ID"}`,
				entry,
			),
		);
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

const foldsOf = (definition: Definition) =>
	definition.kind === "fold"
		? definition.subjects.map(({ entityProperties, ...subject }) => ({
				subject,
				entityProperties,
				events: definition.events,
				scriptSlug: definition.slug,
				...(definition.rollups === undefined ? {} : { rollups: definition.rollups }),
			}))
		: [];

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
 * integration providers they run, and a fold entry for each subject of each fold. A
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
		...(Object.keys(queries).length === 0 ? {} : { queries }),
		hooks: yield* derive(hookOf),
		integrationProviders: yield* derive(integrationProvidersOf),
		folds: definitions.flatMap(({ definition }) => foldsOf(definition)),
		workflows: workflows.map(({ definition: { slug } }) => ({ slug, scriptSlug: slug })),
		operations: yield* derive((entry, definition) =>
			operationOf(entry, definition, authored.metadata.packageId),
		),
	};
});
