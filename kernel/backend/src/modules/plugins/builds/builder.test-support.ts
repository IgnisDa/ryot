import { BunCrypto, BunServices } from "@effect/platform-bun";
import { WORKSPACE_VERSION } from "@ryot-io/contract/modules/system/version";
import { type PluginArchivePackage, readPluginArchive } from "@ryot-io/plugin-archive";
import {
	PLUGIN_SOURCE_ROOTS,
	pluginSourceHash,
	pluginSourcePathIssue,
	type PluginSourceTree,
} from "@ryot-io/plugin-archive/source";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { Effect, FileSystem, Layer, Path } from "effect";

import { hostlessSandboxExecutorLayer } from "#modules/scripts/host/sandbox-executor.test-support";

import { archiveSource, cachedPluginPackage, normalizePluginSource } from "../packages/pipeline";
import { PluginSources } from "../sources/service";
import { PluginSourceBuilder } from "./builder";

/** The builder on real compiler workers and a real sandbox, for sources that declare no dependencies. */
export const pluginSourceBuilderTestLayer = PluginSourceBuilder.layer.pipe(
	Layer.provide(Layer.mock(PluginSources)({})),
	Layer.provide(hostlessSandboxExecutorLayer),
	Layer.provide(BunCrypto.layerSecureRandom),
	Layer.provideMerge(BunServices.layer),
);

/** A builder that answers every build with `build`. */
export const pluginSourceBuilderLayer = (build: PluginSourceBuilder["Service"]["build"]) =>
	Layer.succeed(PluginSourceBuilder, PluginSourceBuilder.of({ build }));

/** Reads the package at `root` into its source tree, as `ryot plugin build` does. */
export const readPluginSourceTree = Effect.fn("readPluginSourceTree")(function* (root: string) {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const paths = [
		...new Bun.Glob(`{${PLUGIN_SOURCE_ROOTS.join(",")}}/**/*`).scanSync({
			cwd: root,
			onlyFiles: true,
		}),
	]
		.filter((sourcePath) => pluginSourcePathIssue(sourcePath) === null)
		.sort(compareCodeUnits);
	const files = yield* Effect.forEach(paths, (sourcePath) =>
		Effect.map(fs.readFile(path.join(root, sourcePath)), (bytes) => [sourcePath, bytes] as const),
	);
	const tree: PluginSourceTree = Object.fromEntries(files);
	return tree;
});

/** The archive `ryot plugin build` wrote, as bytes and as the package ingestion reads from it. */
export const readBuiltArchive = Effect.fn("readBuiltArchive")(function* (archivePath: string) {
	const fs = yield* FileSystem.FileSystem;
	const bytes = yield* fs.readFile(archivePath);
	const archive = yield* readPluginArchive(bytes, WORKSPACE_VERSION);
	return { bytes, archive, pluginPackage: yield* cachedPluginPackage(archive) };
});

export const pluginPackageContentHash = (
	pluginPackage: PluginArchivePackage,
	files: PluginSourceTree,
) =>
	normalizePluginSource(
		pluginPackage.manifest,
		archiveSource({ ...pluginPackage, source: { files, hash: pluginSourceHash(files) } }),
	).pipe(Effect.map(({ contentHash }) => contentHash));
