import type { BadRequest, DbError } from "@ryot-io/contract/errors";
import type { UploadBadRequest } from "@ryot-io/contract/modules/assets/schemas";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { manifestTextIssues } from "@ryot-io/contract/modules/plugins/manifest-text-issues";
import { providerOperationScriptSlug } from "@ryot-io/contract/modules/plugins/provider-inputs";
import {
	limitPluginDiagnostics,
	type PluginConflictError,
	PluginRequestError,
} from "@ryot-io/contract/modules/plugins/schemas";
import { formatCatalogDiagnostic } from "@ryot-io/i18n/catalog";
import { SOURCE_LOCALE } from "@ryot-io/i18n/locale";
import {
	compiledScriptKey,
	decodePluginCatalogs,
	PLUGIN_ARCHIVE_LIMITS,
	type PluginArchive,
	type PluginArchiveCompiledScript,
	PluginArchiveError,
	type PluginArchiveRyotUpgradeRequired,
} from "@ryot-io/plugin-archive";
import { SANDBOX_COMPILED_FORMAT } from "@ryot-io/plugin-backend-compiler/protocol";
import { declaredScriptMetadata } from "@ryot-io/plugin-backend-compiler/script-metadata";
import { SANDBOX_RUNTIME_EXTERNAL_SPECIFIERS } from "@ryot-io/plugin-backend-sdk/imports";
import type { PluginBuildFailure, PluginBuildUnavailable } from "@ryot-io/plugin-build/diagnostics";
import {
	clientArtifactMetadata,
	clientDeclarationHash,
	isPluginClientArtifactContentType,
	PluginClientArtifact,
} from "@ryot-io/plugin-client-contract";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { decodeExecutableText, encodeExecutableText } from "@ryot-io/ts-utils/executable-text";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { canonicalRelativePosixPathIssue } from "@ryot-io/ts-utils/path";
import { auditSandboxEsmOutput } from "@ryot-io/vite-compiler/sandbox-audit";
import { Effect, Match, Result, Schema } from "effect";

import type { ManagedAssetReferenceRejected } from "#lib/domain/managed-asset-writes";

import type { SchemaEvolutionError } from "./schema-evolution";
import type {
	BuiltPluginPackage,
	NormalizedPlugin,
	NormalizedPluginScript,
	PluginScriptDescriptor,
	PluginSource,
} from "./types";
import {
	type PluginPackageReservedError,
	type PluginRevisionIncompatibleError,
	type PluginSurfaceError,
	PluginValidationError,
	validateImportSourceInputSchemas,
	validateIntegrationProviderSettingsSchemas,
} from "./validation";

const digest = sha256Hex;

const approvedRuntimeImports = new Set<string>(SANDBOX_RUNTIME_EXTERNAL_SPECIFIERS);

export const toPluginScriptDescriptor = (
	script: NormalizedPluginScript,
): PluginScriptDescriptor => ({
	slug: script.slug,
	name: script.name,
	entry: script.entry,
	metadata: script.metadata,
	contentHash: script.contentHash,
});

/**
 * Package identity covers the source tree and the manifest as it was recorded, before the upgrade
 * step.
 */
export const pluginContentHash = (
	sourceHash: string,
	manifest: unknown,
	catalogs: Readonly<Record<string, unknown>>,
	scripts: ReadonlyArray<
		Pick<NormalizedPluginScript, "slug" | "entry" | "metadata" | "compiledCode">
	> = [],
	compiledClient?: PluginClientArtifact,
) =>
	digest(
		stableStringify({
			manifest,
			sourceHash,
			catalogs: Object.fromEntries(
				Object.entries(catalogs).map(([locale, catalog]) => [
					locale,
					digest(stableStringify(catalog)),
				]),
			),
			scripts: scripts
				.slice()
				.sort((left, right) => compareCodeUnits(left.slug, right.slug))
				.map(({ slug, entry, metadata, compiledCode }) => ({
					slug,
					entry,
					metadata,
					javascriptHash: digest(compiledCode),
				})),
			compiledClient: compiledClient
				? {
						hash: compiledClient.hash,
						files: compiledClient.files
							.slice()
							.sort((left, right) => compareCodeUnits(left.name, right.name))
							.map(({ name, contents, contentType }) => ({
								name,
								contentType,
								sha256: digest(contents),
							})),
					}
				: null,
		}),
	);

export const verifyPluginClientArtifact = (
	manifest: PluginManifest,
	artifact: PluginClientArtifact,
) => {
	if (!manifest.client) {
		return false;
	}
	const declarationHash = clientDeclarationHash(manifest.client);
	const dependencies = Object.values(manifest.dependencies ?? {});
	return (
		artifact.packageId === manifest.metadata.packageId &&
		artifact.clientDeclarationHash === declarationHash &&
		artifact.imports.every(({ reference }) =>
			dependencies.some(
				(dependency) =>
					dependency.packageId === reference.packageId && dependency.scope === reference.scope,
			),
		) &&
		clientArtifactMetadata(manifest.metadata.packageId, artifact.files, {
			imports: artifact.imports,
			clientDeclarationHash: declarationHash,
		}).hash === artifact.hash
	);
};

/** Archive catalogs are untrusted: decode them, reapply the limits, and resolve manifest text. */
const catalogIssues = (manifest: PluginManifest, catalogs: Readonly<Record<string, unknown>>) => {
	const decoded = decodePluginCatalogs(catalogs);
	if (Result.isFailure(decoded)) {
		return decoded.failure.issues;
	}
	return manifestTextIssues(manifest, decoded.success[SOURCE_LOCALE] ?? {}).map(
		formatCatalogDiagnostic,
	);
};

type CheckedPluginSource = {
	readonly manifest: unknown;
	readonly sourceHash: string;
	readonly catalogs: Readonly<Record<string, unknown>>;
	readonly compiledClient?: undefined | PluginClientArtifact;
	readonly compiledScripts?: undefined | ReadonlyArray<PluginArchiveCompiledScript>;
};

const compiledModuleOperations = (script: PluginManifest["scripts"][number]) =>
	script.kind === "provider" ? script.providerOperations : [undefined];

const pairCompiledScripts = (
	manifest: PluginManifest,
	compiledScripts: ReadonlyArray<PluginArchiveCompiledScript>,
) => {
	const compiledByKey = new Map(
		compiledScripts.map((script) => [compiledScriptKey(script.entry, script.operation), script]),
	);
	const scripts = manifest.scripts.flatMap((declared) =>
		compiledModuleOperations(declared).flatMap((operation) => {
			const compiled = compiledByKey.get(compiledScriptKey(declared.entry, operation));
			return compiled === undefined ? [] : [{ declared, compiled }];
		}),
	);
	return { scripts, compiledByKey };
};

const sameImports = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
	left.length === right.length && left.every((specifier, index) => specifier === right[index]);

export const checkPluginSource = Effect.fn("PluginPipeline.checkPluginSource")(function* (
	manifest: PluginManifest,
	source: CheckedPluginSource,
) {
	const messageIssues = catalogIssues(manifest, source.catalogs);
	if (messageIssues.length > 0) {
		return yield* new PluginValidationError({ issues: messageIssues });
	}
	yield* validateIntegrationProviderSettingsSchemas(manifest);
	yield* validateImportSourceInputSchemas(manifest);
	if (source.compiledScripts === undefined) {
		return yield* new PluginValidationError({ issues: ["Plugin compiled scripts are missing"] });
	}
	const { scripts, compiledByKey } = pairCompiledScripts(manifest, source.compiledScripts);
	if (
		new Set(manifest.scripts.map(({ entry }) => entry)).size !== manifest.scripts.length ||
		compiledByKey.size !== source.compiledScripts.length ||
		scripts.length !==
			manifest.scripts.reduce(
				(count, script) => count + compiledModuleOperations(script).length,
				0,
			) ||
		scripts.length !== source.compiledScripts.length
	) {
		return yield* new PluginValidationError({
			issues: ["Plugin compiled scripts must exactly match manifest script entries"],
		});
	}
	const moduleImports = new Map<string, ReadonlyArray<string>>();
	for (const { declared, compiled: script } of scripts) {
		yield* Effect.try({
			try: () => encodeExecutableText(script.javascript),
			catch: () =>
				new PluginValidationError({
					issues: [`Plugin compiled script JavaScript is not valid UTF-8: ${script.entry}`],
				}),
		});
		const audit = auditSandboxEsmOutput(script.javascript, approvedRuntimeImports);
		if (Result.isFailure(audit)) {
			return yield* new PluginValidationError({
				issues: [
					`Plugin compiled script output is invalid: ${script.entry}: ${audit.failure.message}`,
				],
			});
		}
		if (
			script.operation === undefined
				? !sameImports(audit.success, declared.runtimeImports)
				: audit.success.some((specifier) => !declared.runtimeImports.includes(specifier))
		) {
			return yield* new PluginValidationError({
				issues: [
					`Plugin compiled script runtime imports do not match its manifest: ${script.entry}`,
				],
			});
		}
		moduleImports.set(declared.entry, [
			...(moduleImports.get(declared.entry) ?? []),
			...audit.success,
		]);
	}
	const providerWithUndeclaredImports = manifest.scripts.find(
		(script) =>
			script.kind === "provider" &&
			!sameImports([...new Set(moduleImports.get(script.entry))].sort(), script.runtimeImports),
	);
	if (providerWithUndeclaredImports) {
		return yield* new PluginValidationError({
			issues: [
				`Plugin compiled script runtime imports do not match its manifest: ${providerWithUndeclaredImports.entry}`,
			],
		});
	}
	if (Boolean(manifest.client) !== Boolean(source.compiledClient)) {
		return yield* new PluginValidationError({
			issues: [
				manifest.client
					? "Plugin client manifest is missing its compiled client artifact"
					: "Plugin has a compiled client artifact without a client manifest",
			],
		});
	}
	let compiledClient: undefined | PluginClientArtifact;
	if (source.compiledClient) {
		const client = manifest.client;
		if (!client) {
			return yield* new PluginValidationError({
				issues: ["Plugin client artifact has no client declaration"],
			});
		}
		compiledClient = yield* Schema.decodeEffect(PluginClientArtifact)(source.compiledClient).pipe(
			Effect.mapError(
				() => new PluginValidationError({ issues: ["Plugin compiled client artifact is invalid"] }),
			),
		);
		if (
			compiledClient.packageId !== manifest.metadata.packageId ||
			compiledClient.clientDeclarationHash !== clientDeclarationHash(client) ||
			compiledClient.files.length > PLUGIN_ARCHIVE_LIMITS.maxCompiledClientFiles
		) {
			return yield* new PluginValidationError({
				issues: ["Plugin compiled client artifact does not match the client manifest"],
			});
		}
		let artifactBytes = 0;
		for (const file of compiledClient.files) {
			artifactBytes += file.contents.byteLength;
			if (
				canonicalRelativePosixPathIssue(file.name) !== null ||
				!isPluginClientArtifactContentType(file.contentType) ||
				artifactBytes > PLUGIN_ARCHIVE_LIMITS.maxCompiledClientBytes
			) {
				return yield* new PluginValidationError({
					issues: [`Plugin compiled client artifact file is invalid: ${file.name}`],
				});
			}
			if (file.contentType.startsWith("text/javascript")) {
				yield* Effect.try({
					try: () => decodeExecutableText(file.contents),
					catch: () =>
						new PluginValidationError({
							issues: [`Plugin compiled client artifact file is invalid: ${file.name}`],
						}),
				});
			}
		}
		if (!verifyPluginClientArtifact(manifest, compiledClient)) {
			return yield* new PluginValidationError({
				issues: ["Plugin compiled client artifact content hash is invalid"],
			});
		}
	}
	return pluginContentHash(
		source.sourceHash,
		source.manifest,
		source.catalogs,
		scripts.flatMap(({ declared, compiled }) => normalizedPluginScripts(declared, compiled)),
		compiledClient,
	);
});

export const checkedPluginSource = (
	manifest: PluginManifest,
	source: PluginSource,
	contentHash: string,
) => ({
	manifest,
	contentHash,
	source: source.source,
	catalogs: source.catalogs,
	recordedManifest: source.manifest,
	compiledScripts: source.compiledScripts,
	scripts: pairCompiledScripts(manifest, source.compiledScripts ?? []).scripts,
	...(source.compiledClient ? { compiledClient: source.compiledClient } : {}),
});

/**
 * Checks a source whose recorded manifest the caller already decoded at its boundary as `manifest`.
 */
export const normalizePluginSource = Effect.fn("PluginPipeline.normalizePluginSource")(function* (
	manifest: PluginManifest,
	source: PluginSource,
) {
	return checkedPluginSource(
		manifest,
		source,
		yield* checkPluginSource(manifest, { ...source, sourceHash: source.source.hash }),
	);
});

/** An archive's cached build; an archive without one has no build to install. */
export const cachedPluginPackage = (
	archive: PluginArchive,
): Effect.Effect<BuiltPluginPackage, PluginArchiveError> =>
	archive.cache === undefined
		? Effect.fail(new PluginArchiveError({ reason: "cache-invalid" }))
		: Effect.succeed({
				...archive.cache,
				source: { files: archive.source, hash: archive.sourceHash },
			});

export const archiveSource = (pluginPackage: BuiltPluginPackage): PluginSource => ({
	...pluginPackage,
	manifest: pluginPackage.recordedManifest,
});

export const storedPluginScripts = (declared: PluginManifest["scripts"][number]) => {
	const metadata = declaredScriptMetadata(declared);
	if (metadata.kind !== "provider") {
		return [{ metadata, slug: declared.slug, operation: undefined }];
	}
	const { assetInputs, ...shared } = metadata;
	return metadata.providerOperations.map((operation) => ({
		operation,
		slug: providerOperationScriptSlug(declared.slug, operation),
		metadata: {
			...shared,
			...(operation === "assets" && assetInputs ? { assetInputs } : {}),
			providerOperations: [operation],
		},
	}));
};

const normalizedPluginScripts = (
	declared: PluginManifest["scripts"][number],
	compiled: PluginArchiveCompiledScript,
): NormalizedPluginScript[] =>
	storedPluginScripts(declared).flatMap(({ slug, metadata, operation }) =>
		operation === compiled.operation
			? [
					{
						slug,
						metadata,
						name: declared.name,
						entry: declared.entry,
						compiledCode: compiled.javascript,
						compiledFormat: SANDBOX_COMPILED_FORMAT,
						contentHash: digest(compiled.javascript),
					},
				]
			: [],
	);

export const normalizePluginPackage = (
	input: Effect.Success<ReturnType<typeof normalizePluginSource>>,
) =>
	({
		source: input.source,
		manifest: input.manifest,
		catalogs: input.catalogs,
		contentHash: input.contentHash,
		recordedManifest: input.recordedManifest,
		...(input.compiledClient ? { compiledClient: input.compiledClient } : {}),
		scripts: input.scripts.flatMap(({ declared, compiled }) =>
			normalizedPluginScripts(declared, compiled),
		),
	}) satisfies NormalizedPlugin;

export const validationDiagnostics = (error: PluginValidationError) =>
	limitPluginDiagnostics(
		error.issues.map((message) => ({
			message,
			phase: "validate",
			severity: "error",
			code: "plugin-validation-error",
		})),
	);

const schemaEvolutionCode = (code: SchemaEvolutionError["issues"][number]["code"]) =>
	Match.value(code).pipe(
		Match.when("enum_narrowed", () => "enum-narrowed" as const),
		Match.when("schema_changed", () => "schema-changed" as const),
		Match.when("schema_removed", () => "schema-removed" as const),
		Match.when("property_changed", () => "property-changed" as const),
		Match.when("property_removed", () => "property-removed" as const),
		Match.when("property_type_changed", () => "property-type-changed" as const),
		Match.when("required_property_added", () => "required-property-added" as const),
		Match.exhaustive,
	);

export type StructurablePluginFailure =
	| DbError
	| BadRequest
	| UploadBadRequest
	| PluginArchiveError
	| PluginBuildFailure
	| PluginSurfaceError
	| PluginRequestError
	| PluginConflictError
	| SchemaEvolutionError
	| PluginValidationError
	| PluginBuildUnavailable
	| PluginPackageReservedError
	| ManagedAssetReferenceRejected
	| PluginRevisionIncompatibleError
	| PluginArchiveRyotUpgradeRequired;

const archiveFailure = (error: PluginArchiveError) => {
	const { reason } = error;
	// Only system archives, which never reach a request, are read with their cache.
	if (reason === "cache-invalid") {
		return Effect.die(error);
	}
	return Effect.fail(
		new PluginRequestError({
			reason:
				reason === "rebuild-required"
					? { code: reason }
					: { issue: reason, code: "package-archive-invalid" },
		}),
	);
};

export const structurePluginFailure = <A, R>(
	effect: Effect.Effect<A, StructurablePluginFailure, R>,
) =>
	effect.pipe(
		Effect.catchTags({
			PluginArchiveError: archiveFailure,
			BadRequest: () =>
				Effect.fail(new PluginRequestError({ reason: { code: "upload-unavailable" } })),
			UploadBadRequest: () =>
				Effect.fail(new PluginRequestError({ reason: { code: "upload-unavailable" } })),
			ManagedAssetReferenceRejected: () =>
				Effect.fail(new PluginRequestError({ reason: { code: "asset-forbidden" } })),
			PluginBuildFailure: ({ diagnostics }) =>
				Effect.fail(new PluginRequestError({ reason: { diagnostics, code: "build-failed" } })),
			PluginArchiveRyotUpgradeRequired: ({ release }) =>
				Effect.fail(new PluginRequestError({ reason: { release, code: "ryot-upgrade-required" } })),
			PluginRevisionIncompatibleError: (error: PluginRevisionIncompatibleError) =>
				Effect.fail(new PluginRequestError({ reason: error.requirement })),
			PluginSurfaceError: (error: PluginSurfaceError) =>
				Effect.fail(
					new PluginRequestError({
						reason: { surfaces: error.surfaces, code: "unsupported-manifest-surface" },
					}),
				),
			PluginValidationError: (error: PluginValidationError) =>
				Effect.fail(
					new PluginRequestError({
						reason: { code: "validation-failed", diagnostics: validationDiagnostics(error) },
					}),
				),
			PluginPackageReservedError: (error: PluginPackageReservedError) =>
				Effect.fail(
					new PluginRequestError({
						reason: { packageId: error.packageId, code: "reserved-system-identity" },
					}),
				),
			PluginBuildUnavailable: ({ message }) =>
				Effect.logWarning("plugin build unavailable").pipe(
					Effect.annotateLogs({ message }),
					Effect.andThen(
						Effect.fail(new PluginRequestError({ reason: { code: "build-unavailable" } })),
					),
				),
			SchemaEvolutionError: (error: SchemaEvolutionError) =>
				Effect.fail(
					new PluginRequestError({
						reason: {
							code: "schema-evolution-failed",
							issues: error.issues.map(({ code, path }) => ({
								path,
								code: schemaEvolutionCode(code),
							})),
						},
					}),
				),
		}),
	);
