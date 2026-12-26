import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import type { PluginClientEntry } from "@ryot-io/contract/modules/plugins/manifest/client";
import type { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { manifestCatalogs } from "@ryot-io/contract/testing";
import { pluginSourceHash } from "@ryot-io/plugin-archive/source";
import {
	compiledPluginModules,
	derivePluginSandboxScripts,
} from "@ryot-io/plugin-build/backend/plugin-manifest";
import {
	clientArtifactMetadata,
	clientDeclarationHash,
	type PluginClientArtifact,
} from "@ryot-io/plugin-client-contract";
import { CATALOG_MESSAGES_MODULE } from "@ryot-io/plugin-kit/messages-module";
import { compilePluginCatalog } from "@ryot-io/plugin-kit/testing";
import { Effect, FileSystem, Schema, Stream } from "effect";

import { normalizePluginSource } from "./packages/pipeline";
import type { PluginSource, PluginSourceFiles } from "./packages/types";
import { decodePluginManifest } from "./packages/validation";

export class PluginSourceError extends Schema.TaggedError<
	PluginSourceError,
	{ readonly brand: unique symbol }
>()("PluginSourceError", { message: Schema.String }) {}

const fixtureSourceFiles = {
	"manifest/plugin.ts": new TextEncoder().encode("export default { fixture: true };\n"),
};

/** The source tree that test packages built in memory record: a manifest module only. */
export const fixturePluginSource: PluginSourceFiles = {
	files: fixtureSourceFiles,
	hash: pluginSourceHash(fixtureSourceFiles),
};

export const withCatalogs = <Source extends { readonly manifest: PluginManifest }>(
	source: Source,
) => ({ ...source, catalogs: manifestCatalogs(source.manifest) });

/** A package built in memory records its manifest as it is, including overrides a test spread in. */
export const recordedAsBuilt = <Source extends { readonly manifest: PluginManifest }>(
	source: Source,
) => ({ ...source, recordedManifest: source.manifest });

export const fixtureClientArtifact = (
	packageId: PluginPackageId,
	client: PluginClientEntry,
	imports: PluginClientArtifact["imports"] = [],
): PluginClientArtifact => {
	const files = [
		{
			staticImports: [],
			name: "index.html",
			contentType: "text/html; charset=utf-8",
			contents: new TextEncoder().encode("<!doctype html><html></html>"),
		},
		{
			name: "module.js",
			staticImports: [],
			contentType: "text/javascript; charset=utf-8",
			contents: new TextEncoder().encode("export {};"),
		},
	];
	return {
		...clientArtifactMetadata(packageId, files, {
			imports,
			clientDeclarationHash: clientDeclarationHash(client),
		}),
		files,
	};
};

const pluginSourcePaths = (packageRoot: string) =>
	Stream.fromAsyncIterable(
		new Bun.Glob("**/*.ts").scan({ onlyFiles: true, cwd: packageRoot, followSymlinks: false }),
		(error) => new PluginSourceError({ message: String(error) }),
	).pipe(
		Stream.filter((path) => !path.endsWith(".test.ts") && path !== CATALOG_MESSAGES_MODULE),
		Stream.runCollect,
	);

export const loadPluginSandboxScripts = Effect.fn("loadPluginSandboxScripts")(function* (
	packageRoot: string,
) {
	const fs = yield* FileSystem.FileSystem;
	const paths = yield* pluginSourcePaths(packageRoot);
	const entries = yield* Effect.forEach(paths, (path) =>
		fs
			.readFile(`${packageRoot}/${path}`)
			.pipe(
				Effect.mapBoth({
					onSuccess: (contents) => [path, contents] as const,
					onFailure: (error) => new PluginSourceError({ message: String(error) }),
				}),
			),
	);
	const files = Object.fromEntries(entries);
	const catalog = yield* compilePluginCatalog(packageRoot);
	return yield* derivePluginSandboxScripts(
		Object.fromEntries(
			Object.entries(files)
				.filter(([path]) => path.startsWith("backend/") || path.startsWith("shared/"))
				.map(([path, contents]) => [
					path,
					new TextDecoder("utf-8", { fatal: true }).decode(contents),
				]),
		),
		catalog,
	);
});

export const loadPluginSource = (packageRoot: string, manifest: PluginManifest) =>
	Effect.gen(function* () {
		const outputs = yield* loadPluginSandboxScripts(packageRoot);
		const byEntry = new Map(outputs.map((output) => [output.script.entry, output]));
		const compiledScripts = compiledPluginModules(
			manifest.scripts.flatMap(({ entry }) => byEntry.get(entry) ?? []),
		);
		const scripts = manifest.scripts.map((script) => {
			const output = byEntry.get(script.entry);
			return output ? { ...script, runtimeImports: output.script.runtimeImports } : script;
		});
		return {
			compiledScripts,
			source: fixturePluginSource,
			manifest: { ...manifest, scripts },
			catalogs: manifestCatalogs(manifest),
			...(manifest.client
				? { compiledClient: fixtureClientArtifact(manifest.metadata.packageId, manifest.client) }
				: {}),
		} satisfies PluginSource;
	});

/** Decodes and normalizes a source built in memory, whose manifest is its own recorded form. */
export const normalizeInMemorySource = (
	source: Omit<PluginSource, "source"> & { readonly source?: PluginSourceFiles },
) =>
	decodePluginManifest(source.manifest).pipe(
		Effect.flatMap((manifest) =>
			normalizePluginSource(manifest, { source: fixturePluginSource, ...source }),
		),
	);
