#!/usr/bin/env bun

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { WORKSPACE_VERSION } from "@ryot-io/contract/modules/system/version";
import {
	ClientImageManifestJson,
	equalArtifacts,
	parseClientImageManifest,
} from "@ryot-io/kernel-backend/modules/pages/bundles/image-artifacts";
import {
	kernelAnalyticsRenderer,
	kernelCalendarRenderer,
	kernelCollectionBrowserRenderer,
	kernelCollectionDetailRenderer,
	kernelEntityBrowserRenderer,
	kernelHomeRenderer,
	kernelResultsTableRenderer,
} from "@ryot-io/kernel-renderers";
import { readPluginArchive } from "@ryot-io/plugin-archive";
import { compileClientPluginModule } from "@ryot-io/plugin-build/client/module";
import { buildClientRuntime } from "@ryot-io/plugin-build/client/runtime";
import { compilerPlatformLayer } from "@ryot-io/plugin-build/vite/platform";
import { clientArtifactMetadata, type PluginClientArtifact } from "@ryot-io/plugin-client-contract";
import { Effect, FileSystem, Layer, Path, Schema } from "effect";

import { writeReleaseNotes } from "./release-notes";
import { readShippedPlugins } from "./shipped-plugins";

const serverRoot = Bun.fileURLToPath(new URL("..", import.meta.url));

const prepareLayout = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	for (const directory of ["plugins", "storage", "work", "tmp"]) {
		yield* fs.makeDirectory(directory, { recursive: true });
	}
	yield* fs.remove("src/drizzle", { force: true, recursive: true });
	yield* fs.symlink("../../../kernel/backend/src/drizzle", "src/drizzle");
});

export const assemble = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const plugins = yield* readShippedPlugins;
	yield* prepareLayout;
	yield* fs.remove("sandboxd", { force: true, recursive: true });
	yield* fs.copy(path.resolve(serverRoot, "../../kernel/sandbox/dist"), "sandboxd");
	yield* writeReleaseNotes;
	const shippedArtifacts: PluginClientArtifact[] = [];
	for (const plugin of plugins) {
		const destination = path.join("plugins", `${plugin.packageId}.zip`);
		yield* fs.makeDirectory(path.dirname(destination), { recursive: true });
		yield* fs.copyFile(plugin.archive, destination);
		const { cache: archive } = yield* readPluginArchive(
			yield* fs.readFile(destination),
			WORKSPACE_VERSION,
		);
		if (!archive) {
			return yield* Effect.die(
				new Error(`Shipped plugin ${plugin.packageId} has no prebuilt cache`),
			);
		}
		if (archive.compiledClient) {
			if (
				clientArtifactMetadata(archive.manifest.metadata.packageId, archive.compiledClient.files, {
					imports: archive.compiledClient.imports,
					clientDeclarationHash: archive.compiledClient.clientDeclarationHash,
				}).hash !== archive.compiledClient.hash
			) {
				return yield* Effect.die(
					new Error(`Shipped plugin ${plugin.packageId} has an invalid client artifact hash`),
				);
			}
			shippedArtifacts.push(archive.compiledClient);
		}
	}

	const clientRuntime = yield* buildClientRuntime;

	const kernelRenderers = [
		kernelAnalyticsRenderer,
		kernelCalendarRenderer,
		kernelCollectionBrowserRenderer,
		kernelEntityBrowserRenderer,
		kernelResultsTableRenderer,
		kernelCollectionDetailRenderer,
		kernelHomeRenderer,
	];
	const compiledRenderers = yield* Effect.forEach(kernelRenderers, (renderer) =>
		compileClientPluginModule({
			kind: "kernel",
			name: renderer.name,
			files: renderer.files,
			publicExports: { page: { kind: "page", entry: renderer.definition.entry } },
		}).pipe(
			Effect.map(({ artifact }) => ({
				artifact,
				name: renderer.name,
				sourceHash: renderer.sourceHash,
			})),
		),
	);
	const manifest = {
		runtime: clientRuntime,
		renderers: compiledRenderers,
		publicArtifactHashes: [
			...new Set([
				clientRuntime.artifact.hash,
				...compiledRenderers.map(({ artifact }) => artifact.hash),
				...shippedArtifacts.map(({ hash }) => hash),
			]),
		].sort(),
	};
	const image = yield* parseClientImageManifest(manifest);
	const shippedByHash = new Map<string, PluginClientArtifact>();
	for (const artifact of shippedArtifacts) {
		const existing =
			image.imageArtifactsByHash.get(artifact.hash) ?? shippedByHash.get(artifact.hash);
		if (existing && !equalArtifacts(existing, artifact)) {
			return yield* Effect.die(
				new Error(`Shipped client artifact hash collision: ${artifact.hash}`),
			);
		}
		shippedByHash.set(artifact.hash, artifact);
	}
	return yield* fs.writeFileString(
		path.join("plugins", "client-image.json"),
		yield* Schema.encodeEffect(ClientImageManifestJson)(manifest),
	);
});

if (import.meta.main) {
	BunRuntime.runMain(
		assemble.pipe(Effect.provide(Layer.merge(BunServices.layer, compilerPlatformLayer))),
	);
}
