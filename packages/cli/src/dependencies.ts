import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import {
	pluginPackageKey,
	type PluginPackageReference,
} from "@ryot-io/contract/modules/plugins/references";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { PLUGIN_SOURCE_MANIFEST_ENTRY } from "@ryot-io/plugin-archive/source";
import {
	compilePluginManifestModule,
	compilePluginScripts,
} from "@ryot-io/plugin-build/backend/plugin-manifest";
import { declareCompiledPlugin } from "@ryot-io/plugin-build/compiled-declarations";
import { PluginDeclarer } from "@ryot-io/plugin-build/ports";
import { Effect, FileSystem, Option, Path, Result, Schema } from "effect";

import { backendCompilationFailure, bunPluginDeclarer, collectDeclarationInputs } from "./declare";
import { BuildError, buildFailureError } from "./diagnostics";

const ManifestIdentity = Schema.Struct({
	kind: Schema.Literal("manifest"),
	manifest: Schema.Struct({ metadata: Schema.Struct({ packageId: PluginPackageId }) }),
});
const PackageDependencies = Schema.optional(Schema.Record(Schema.String, Schema.String));
const PackageJson = Schema.Struct({
	dependencies: PackageDependencies,
	devDependencies: PackageDependencies,
	peerDependencies: PackageDependencies,
});

const findInstalledPackage = Effect.fnUntraced(function* (name: string, from: string) {
	const path = yield* Path.Path;
	const fs = yield* FileSystem.FileSystem;
	for (let directory = from; ; directory = path.dirname(directory)) {
		const candidate = path.join(directory, "node_modules", name);
		if (yield* fs.exists(path.join(candidate, "package.json"))) {
			return Option.some(yield* fs.realPath(candidate));
		}
		if (path.dirname(directory) === directory) {
			return Option.none<string>();
		}
	}
});

const readPackageJson = Effect.fnUntraced(function* (directory: string) {
	const path = yield* Path.Path;
	const fs = yield* FileSystem.FileSystem;
	const source = yield* fs.readFileString(path.join(directory, "package.json"));
	return yield* Schema.decodeEffect(Schema.fromJsonString(PackageJson))(source).pipe(
		Effect.mapError(
			(error) => new BuildError({ message: `Invalid package.json: ${String(error)}` }),
		),
	);
});

const readCandidate = Effect.fnUntraced(function* (directory: string) {
	const inputs = yield* collectDeclarationInputs(directory);
	const manifestModule = yield* compilePluginManifestModule(inputs.files, inputs.catalog).pipe(
		Effect.mapError(backendCompilationFailure),
	);
	const fragment = yield* bunPluginDeclarer.declare(PLUGIN_SOURCE_MANIFEST_ENTRY, manifestModule);
	const identity = yield* Schema.decodeUnknownEffect(ManifestIdentity)(fragment).pipe(
		Effect.mapError(
			(error) => new BuildError({ message: `Invalid plugin identity: ${String(error)}` }),
		),
	);
	return {
		...inputs,
		fragment,
		directory,
		manifestModule,
		packageId: identity.manifest.metadata.packageId,
	};
});

type Candidate = Effect.Success<ReturnType<typeof readCandidate>>;
const loadCandidate = (name: string, directory: string) =>
	readCandidate(directory).pipe(
		Effect.catchTag("PluginBuildFailure", (failure) =>
			Effect.fail(buildFailureError(`Unable to declare ${name}`, failure)),
		),
		Effect.result,
	);
type CandidateResult = Effect.Success<ReturnType<typeof loadCandidate>>;
const declareCandidate = Effect.fnUntraced(
	function* (snapshot: Candidate, _name: string) {
		const scripts = yield* compilePluginScripts(snapshot.files, snapshot.catalog).pipe(
			Effect.mapError(backendCompilationFailure),
		);
		const manifest = yield* declareCompiledPlugin(
			{ ...scripts, manifestModule: snapshot.manifestModule },
			snapshot,
		).pipe(Effect.provideService(PluginDeclarer, bunPluginDeclarer));
		return { manifest, tree: snapshot.tree, scripts: scripts.scripts, catalog: snapshot.catalog };
	},
	(effect, _snapshot, name) =>
		effect.pipe(
			Effect.catchTag("PluginBuildFailure", (failure) =>
				Effect.fail(buildFailureError(`Unable to declare ${name}`, failure)),
			),
		),
);

export const makeDependencyResolver = () => {
	const snapshots = new Map<string, CandidateResult>();
	const declared = new Map<string, Effect.Success<ReturnType<typeof declareCandidate>>>();
	const pinned = new Map<string, string>();
	const readInstalled = Effect.fnUntraced(function* (directory: string) {
		const path = yield* Path.Path;
		const fs = yield* FileSystem.FileSystem;
		const { dependencies, devDependencies, peerDependencies } = yield* readPackageJson(directory);
		const candidates = new Map<
			PluginPackageId,
			BuildError | { readonly name: string; readonly snapshot: Candidate }
		>();
		const unloadable: string[] = [];
		for (const name of Object.keys({ ...peerDependencies, ...devDependencies, ...dependencies })) {
			const location = yield* findInstalledPackage(name, directory);
			if (
				Option.isNone(location) ||
				!(yield* fs.exists(path.join(location.value, PLUGIN_SOURCE_MANIFEST_ENTRY)))
			) {
				continue;
			}
			const result = snapshots.get(location.value) ?? (yield* loadCandidate(name, location.value));
			snapshots.set(location.value, result);
			if (Result.isFailure(result)) {
				unloadable.push(`${name} (${result.failure.message})`);
				continue;
			}
			const snapshot = result.success;
			const prior = candidates.get(snapshot.packageId);
			if (prior === undefined) {
				candidates.set(snapshot.packageId, { name, snapshot });
			} else if (
				!(prior instanceof BuildError) &&
				prior.snapshot.directory !== snapshot.directory
			) {
				candidates.set(
					snapshot.packageId,
					new BuildError({
						message: `Installed packages ${prior.name} and ${name} both declare '${snapshot.packageId}'`,
					}),
				);
			}
		}
		return { candidates, unloadable };
	});
	const indexes = new Map<string, Effect.Success<ReturnType<typeof readInstalled>>>();

	const resolve = Effect.fn("resolveDependency")(function* (
		directory: string,
		reference: PluginPackageReference,
	) {
		const indexed = indexes.get(directory) ?? (yield* readInstalled(directory));
		indexes.set(directory, indexed);
		const candidate = indexed.candidates.get(reference.packageId);
		if (candidate === undefined) {
			const { unloadable } = indexed;
			return yield* new BuildError({
				message: `Dependency ${reference.scope} package '${reference.packageId}' is not an installed plugin package${unloadable.length === 0 ? "" : `; unable to load ${unloadable.join(", ")}`}`,
			});
		}
		if (candidate instanceof BuildError) {
			return yield* candidate;
		}
		const { name, snapshot } = candidate;
		const key = pluginPackageKey(reference);
		const prior = pinned.get(key);
		if (prior !== undefined && prior !== snapshot.directory) {
			return yield* new BuildError({
				message: `Dependency ${reference.scope} package '${reference.packageId}' resolves to both ${prior} and ${snapshot.directory}`,
			});
		}
		pinned.set(key, snapshot.directory);
		const installed = declared.get(snapshot.directory) ?? (yield* declareCandidate(snapshot, name));
		declared.set(snapshot.directory, installed);
		return { ...installed, scope: reference.scope, directory: snapshot.directory };
	});

	const closure = Effect.fn("dependencyClosure")(function* (
		cwd: string,
		manifest: Pick<PluginManifest, "dependencies">,
	) {
		const visited = new Map<string, Effect.Success<ReturnType<typeof resolve>>>();
		const visit = Effect.fnUntraced(function* (
			directory: string,
			importer: Pick<PluginManifest, "dependencies">,
		): Effect.fn.Return<
			void,
			Effect.Error<ReturnType<typeof resolve>>,
			Effect.Services<ReturnType<typeof resolve>>
		> {
			for (const reference of Object.values(importer.dependencies ?? {})) {
				const dependency = yield* resolve(directory, reference);
				const key = pluginPackageKey(reference);
				if (!visited.has(key)) {
					visited.set(key, dependency);
					yield* visit(dependency.directory, dependency.manifest);
				}
			}
		});
		yield* visit(cwd, manifest);
		return [...visited.values()];
	});
	return { resolve, closure };
};
