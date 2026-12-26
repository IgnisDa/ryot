import { WORKSPACE_VERSION } from "@ryot-io/contract/modules/system/version";
import { readPluginArchive } from "@ryot-io/plugin-archive";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { Context, Effect, FileSystem, Layer, Path } from "effect";

import { AppConfig } from "#platform/config/service";

import { archiveSource, cachedPluginPackage, normalizePluginSource } from "./pipeline";
import type { BuiltPluginPackage } from "./types";
import {
	PluginValidationError,
	validatePluginManifestPolicy,
	validatePluginScriptEntries,
} from "./validation";

export const readSystemPlugin = Effect.fnUntraced(function* (bytes: Uint8Array) {
	return yield* cachedPluginPackage(yield* readPluginArchive(bytes, WORKSPACE_VERSION));
});

export const indexSystemPlugin = Effect.fn("indexSystemPlugin")(function* (bytes: Uint8Array) {
	const pkg = yield* readSystemPlugin(bytes);
	const { manifest } = pkg;
	const { contentHash } = yield* normalizePluginSource(manifest, archiveSource(pkg));
	yield* validatePluginManifestPolicy(manifest, { scope: "system" });
	yield* validatePluginScriptEntries(manifest);
	return {
		contentHash,
		archiveHash: sha256Hex(bytes),
		manifest: {
			metadata: { packageId: manifest.metadata.packageId },
			importSources: manifest.importSources.map(({ slug }) => ({ slug })),
			integrationProviders: manifest.integrationProviders.map(({ slug }) => ({ slug })),
			entitySchemas: manifest.entitySchemas.map(({ slug, name, eventSchemas }) => ({
				slug,
				name,
				eventSchemas: eventSchemas.map((event) => ({
					slug: event.slug,
					history: event.history,
					eventGroup: event.eventGroup,
				})),
			})),
		},
	};
});

export type IndexedSystemPlugin = IndexEntry & { readonly bytes: Uint8Array };
type IndexEntry = Effect.Success<ReturnType<typeof indexSystemPlugin>>;

declare const RYOT_SHIPPED_PLUGINS: ReadonlyArray<IndexEntry>;

export const discoverSystemPlugins = Effect.fn("discoverSystemPlugins")(function* (
	root: string,
	index: ReadonlyArray<IndexEntry> = typeof RYOT_SHIPPED_PLUGINS === "undefined"
		? []
		: RYOT_SHIPPED_PLUGINS,
) {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	if (!(yield* fs.exists(root))) {
		return [];
	}

	const archivePaths: Array<string> = [];
	for (const publisher of (yield* fs.readDirectory(root)).sort()) {
		const publisherPath = path.join(root, publisher);
		if ((yield* fs.stat(publisherPath)).type !== "Directory") {
			continue;
		}
		for (const filename of (yield* fs.readDirectory(publisherPath)).sort()) {
			const archivePath = path.join(publisherPath, filename);
			if (filename.endsWith(".zip") && (yield* fs.stat(archivePath)).type === "File") {
				archivePaths.push(archivePath);
			}
		}
	}
	const sources: Array<BuiltPluginPackage | IndexedSystemPlugin> = [];
	for (const archivePath of archivePaths) {
		const bytes = yield* fs.readFile(archivePath);
		const hash = sha256Hex(bytes);
		const indexed = index.find((entry) => entry.archiveHash === hash);
		const source = indexed ? { ...indexed, bytes } : yield* readSystemPlugin(bytes);
		if (
			sources.some(
				({ manifest }) => manifest.metadata.packageId === source.manifest.metadata.packageId,
			)
		) {
			return yield* new PluginValidationError({
				issues: [`Duplicate bundled package identity ${source.manifest.metadata.packageId}`],
			});
		}
		sources.push(source);
	}
	return sources;
});

export class SystemPlugins extends Context.Service<SystemPlugins>()(
	"@ryot-io/kernel-backend/modules/plugins/packages/system/SystemPlugins",
	{
		make: Effect.gen(function* () {
			const config = yield* AppConfig;
			const sources = yield* discoverSystemPlugins(config.server.pluginsSystemDir);
			const packageIds = new Set(sources.map(({ manifest }) => manifest.metadata.packageId));
			return { sources, packageIds };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
