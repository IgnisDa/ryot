import {
	AuthoredPluginManifest as AuthoredPluginManifestSchema,
	DERIVED_MANIFEST_KEYS,
	PluginEntityFold,
	PluginHook,
	PluginImportSource,
	PluginIntegrationProvider,
	PluginOperationPublic,
	PluginProvider,
	type PluginScript,
} from "@ryot-app/contract/modules/plugins/manifest";
import { declareFolds } from "@ryot-app/definitions/plugin-folds";
import { operationJsonSchema } from "@ryot-app/plugin-kit/operations";
import { Clock, Effect, FileSystem, Path, Random, Schema, Stream } from "effect";

export class BuildError extends Schema.TaggedError<BuildError, { readonly brand: unique symbol }>()(
	"BuildError",
	{ message: Schema.String },
) {}
const PackageDependencies = Schema.optional(Schema.Record(Schema.String, Schema.String));

const PackageJson = Schema.Struct({
	dependencies: PackageDependencies,
	devDependencies: PackageDependencies,
	peerDependencies: PackageDependencies,
	exports: Schema.optional(
		Schema.Struct({
			".": Schema.optional(Schema.Struct({ default: Schema.optional(Schema.String) })),
		}),
	),
});
export type AuthoredPluginManifest = Schema.Schema.Type<typeof AuthoredPluginManifestSchema>;
export const readPackageJson = Effect.fn("readPackageJson")(function* (directory: string) {
	const path = yield* Path.Path;
	const fs = yield* FileSystem.FileSystem;
	const source = yield* fs.readFileString(path.join(directory, "package.json"));
	return yield* Schema.decodeEffect(Schema.fromJsonString(PackageJson))(source).pipe(
		Effect.mapError(
			(error) => new BuildError({ message: `Invalid package.json: ${String(error)}` }),
		),
	);
});

export const importModule = Effect.fn("importModule")(function* (directory: string, entry: string) {
	const path = yield* Path.Path;
	const moduleUrl = yield* path.toFileUrl(path.resolve(directory, entry));
	const cacheBust = yield* Clock.currentTimeMillis;
	const cacheBustNonce = yield* Random.nextInt;
	return yield* Effect.tryPromise({
		catch: (error) => new BuildError({ message: `Unable to load ${entry}: ${String(error)}` }),
		try: (): Promise<unknown> =>
			import(`${moduleUrl.href}?cacheBust=${cacheBust}-${cacheBustNonce}`),
	});
});

export const decodeManifestModule = (module: unknown, label: string) =>
	Schema.decodeUnknownEffect(
		Schema.Struct({
			default: Schema.Record(Schema.String, Schema.Unknown).pipe(
				Schema.check(
					Schema.makeFilter((manifest) => {
						const derived = DERIVED_MANIFEST_KEYS.filter((key) => Object.hasOwn(manifest, key));
						return (
							derived.length === 0 ||
							`The authored manifest declares ${derived.join(", ")}, which plugin build derives from definitions`
						);
					}),
				),
				Schema.decodeTo(AuthoredPluginManifestSchema),
			),
		}),
	)(module).pipe(
		Effect.mapBoth({
			onSuccess: (decoded) => decoded.default,
			onFailure: (error) =>
				new BuildError({ message: `Invalid plugin manifest${label}: ${String(error)}` }),
		}),
	);
const SchemaValue = Schema.declare((value: unknown): value is Schema.Constraint =>
	Schema.isSchema(value),
);

const OperationResult = Schema.declare(
	(value: unknown): value is { readonly fields: { readonly output: Schema.Constraint } } =>
		Schema.isSchema(value) &&
		"fields" in value &&
		typeof value.fields === "object" &&
		value.fields !== null &&
		"output" in value.fields &&
		Schema.isSchema(value.fields.output),
);

const DefinitionIdentity = <const Kind extends PluginScript["kind"]>(kind: Kind) =>
	Schema.Struct({ slug: Schema.String, name: Schema.String, kind: Schema.Literal(kind) });

const Declarations = Schema.optional(Schema.Array(Schema.Record(Schema.String, Schema.Unknown)));

const DefinitionModule = Schema.Struct({
	default: Schema.Union([
		Schema.Struct({
			input: SchemaValue,
			output: OperationResult,
			manifest: DefinitionIdentity("operation"),
			public: Schema.optional(PluginOperationPublic),
		}),
		Schema.Struct({
			manifest: DefinitionIdentity("fold"),
			rollups: PluginEntityFold.fields.rollups,
			events: PluginEntityFold.fields.eventSchemaSlugs,
			subject: Schema.Record(Schema.String, PluginEntityFold.fields.entityProperties),
		}),
		Schema.Struct({
			importSources: Declarations,
			integrationProviders: Declarations,
			manifest: DefinitionIdentity("workflow"),
		}),
		Schema.Struct({
			integrationProviders: Declarations,
			retry: Schema.optional(Schema.Unknown),
			trigger: Schema.Record(Schema.String, Schema.Unknown),
			manifest: Schema.Struct({
				...DefinitionIdentity("automation").fields,
				automationType: Schema.Literals(["automation", "policy"]),
			}),
		}),
		Schema.Struct({
			name: Schema.Unknown,
			information: Schema.Unknown,
			entitySchema: Schema.Unknown,
			manifest: DefinitionIdentity("provider"),
		}),
	]),
});

type Definition = Schema.Schema.Type<typeof DefinitionModule>["default"];

const isWorkflow = (
	definition: Definition,
): definition is Extract<Definition, { readonly manifest: { readonly kind: "workflow" } }> =>
	definition.manifest.kind === "workflow";

/** Decodes an entry the build derives from `entry`, naming the definition when it is invalid. */
const declaration = <S extends Schema.Top>(schema: S, entry: string, value: unknown) =>
	Schema.decodeUnknownEffect(schema)(value).pipe(
		Effect.mapError(
			(error) => new BuildError({ message: `Invalid declaration in ${entry}: ${String(error)}` }),
		),
	);

const operationOf = (entry: string, definition: Definition) => {
	const declared = "public" in definition ? definition.public : undefined;
	return !("public" in definition) || declared === undefined
		? Effect.succeed([])
		: Effect.try({
				catch: (error) =>
					new BuildError({
						message: `Operation ${definition.manifest.slug} in ${entry} has no JSON schema: ${String(error)}`,
					}),
				try: () => [
					{
						...declared,
						slug: definition.manifest.slug,
						scriptSlug: definition.manifest.slug,
						input: operationJsonSchema(definition.input),
						output: operationJsonSchema(definition.output.fields.output),
					},
				],
			});
};

const hookOf = (entry: string, definition: Definition) => {
	if (!("trigger" in definition)) {
		return Effect.succeed([]);
	}
	const { inputProjection: _inputProjection, ...trigger } = definition.trigger;
	const { slug, name, automationType } = definition.manifest;
	return declaration(PluginHook, entry, {
		...trigger,
		slug,
		name,
		scriptSlug: slug,
		stage: automationType === "policy" ? "before" : "after",
		...(definition.retry === undefined ? {} : { retry: definition.retry }),
	}).pipe(Effect.map((hook) => [hook]));
};

const integrationProvidersOf = (entry: string, definition: Definition) => {
	if (!("integrationProviders" in definition)) {
		return Effect.succeed([]);
	}
	const { slug, kind } = definition.manifest;
	return Effect.forEach(definition.integrationProviders ?? [], (provider) =>
		declaration(
			PluginIntegrationProvider,
			entry,
			kind === "workflow" ? { ...provider, scriptSlug: slug } : { ...provider, lot: "push" },
		),
	);
};

/**
 * The manifest entries a plugin's definitions declare: operations that declare `public`, providers,
 * the hooks of automations and policies, workflows with the import sources and integration
 * providers they run, and each fold's declaration on its subjects' entity schemas.
 */
export const declareDefinitions = Effect.fn("declareDefinitions")(function* (
	directory: string,
	manifest: AuthoredPluginManifest,
	entries: ReadonlyArray<{ readonly entry: string; readonly slug?: string }>,
) {
	const definitions = yield* Effect.forEach(entries, ({ slug, entry }) =>
		importModule(directory, entry).pipe(
			Effect.flatMap(Schema.decodeUnknownEffect(DefinitionModule)),
			Effect.mapError(
				(error) => new BuildError({ message: `Invalid definition in ${entry}: ${String(error)}` }),
			),
			Effect.filterOrFail(
				({ default: definition }) => slug === undefined || definition.manifest.slug === slug,
				({ default: definition }) =>
					new BuildError({
						message: `The definition in ${entry} declares slug ${slug} but runs as ${definition.manifest.slug}`,
					}),
			),
			Effect.map((module) => ({ entry, definition: module.default })),
		),
	);
	const derive = <A, E>(
		select: (entry: string, definition: Definition) => Effect.Effect<ReadonlyArray<A>, E>,
	) =>
		Effect.forEach(definitions, ({ entry, definition }) => select(entry, definition)).pipe(
			Effect.map((declared) => declared.flat()),
		);
	const workflows = definitions.flatMap(({ definition }) =>
		isWorkflow(definition) ? [definition] : [],
	);
	const importSources = yield* Effect.forEach(
		workflows.flatMap(({ manifest: { slug }, importSources: sources = [] }) =>
			sources.map((source) => ({ ...source, workflowSlug: slug })),
		),
		(source) => declaration(PluginImportSource, `the workflow ${source.workflowSlug}`, source),
	);
	const providers = yield* derive((entry, definition) =>
		"entitySchema" in definition
			? declaration(PluginProvider, entry, {
					name: definition.name,
					slug: definition.manifest.slug,
					information: definition.information,
					rootEntitySchemaSlug: definition.entitySchema,
				}).pipe(Effect.map((provider) => [provider]))
			: Effect.succeed([]),
	);
	const entitySchemas = yield* Effect.try({
		catch: (error) =>
			new BuildError({ message: error instanceof Error ? error.message : String(error) }),
		try: () =>
			declareFolds(
				manifest.entitySchemas,
				definitions.flatMap(({ definition }) => ("subject" in definition ? [definition] : [])),
			),
	});
	return {
		...manifest,
		providers,
		importSources,
		entitySchemas,
		hooks: yield* derive(hookOf),
		operations: yield* derive(operationOf),
		integrationProviders: yield* derive(integrationProvidersOf),
		workflows: workflows.map(({ manifest: { slug } }) => ({ slug, scriptSlug: slug })),
	};
});

export type DeclaredPluginManifest = Effect.Success<ReturnType<typeof declareDefinitions>>;
const sandboxEntries = (cwd: string) =>
	Stream.fromAsyncIterable(
		new Bun.Glob("backend/**/*.sandbox.ts").scan({ cwd, onlyFiles: true }),
		(error) => new BuildError({ message: `Unable to discover backend sources: ${String(error)}` }),
	).pipe(
		Stream.runCollect,
		Effect.map((entries) => entries.sort()),
	);

export const loadManifest = Effect.fn("loadManifest")(function* (cwd: string) {
	const manifestEntry = (yield* readPackageJson(cwd)).exports?.["."]?.default;
	if (manifestEntry === undefined) {
		return yield* new BuildError({ message: 'package.json must define exports["."].default' });
	}
	return yield* decodeManifestModule(yield* importModule(cwd, manifestEntry), "");
});
/** Declares an authored plugin package's derived manifest entries from all its sandbox definitions. */
export const declarePluginPackage = Effect.fn("declarePluginPackage")(function* (
	directory: string,
	manifest: AuthoredPluginManifest,
) {
	const entries = yield* sandboxEntries(directory);
	return yield* declareDefinitions(
		directory,
		manifest,
		entries.map((entry) => ({ entry })),
	);
});

/** The manifest `ryot plugin build` declares for the package at `cwd`, without its compiled scripts. */
export const declarePluginManifest = Effect.fn("declarePluginManifest")(function* (cwd: string) {
	return yield* declarePluginPackage(cwd, yield* loadManifest(cwd));
});
