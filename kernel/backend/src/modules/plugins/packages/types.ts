import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import type {
	PluginArchiveCatalogs,
	PluginArchiveCompiledScript,
	PluginArchivePackage,
} from "@ryot-io/plugin-archive";
import type { PluginSourceTree } from "@ryot-io/plugin-archive/source";
import type { PluginScriptMetadata } from "@ryot-io/plugin-backend-compiler/script-metadata";
import type { PluginClientArtifact } from "@ryot-io/plugin-client-contract";

export type PluginPersistenceIdentity = PluginOwnership & { readonly pluginId?: string };

/** A revision's authoring source tree and its `pluginSourceHash`. */
export type PluginSourceFiles = { readonly hash: string; readonly files: PluginSourceTree };

export type StoredPlugin = PluginRevision & StoredPluginIdentity & { readonly status: string };

/** A build, an archive's cache or the server's, with the source it was built from. */
export type BuiltPluginPackage = PluginArchivePackage & { readonly source: PluginSourceFiles };

export type NormalizedPluginScript = PluginScriptDescriptor & {
	readonly compiledCode: string;
	readonly compiledFormat: number;
};

export type PluginRevision = {
	readonly contentHash: string;
	readonly manifest: PluginManifest;
	readonly scripts: ReadonlyArray<PluginScriptDescriptor>;
};

export type StoredPluginIdentity = PluginOwnership & {
	readonly id: string;
	readonly activationId: string;
	readonly packageId: PluginManifest["metadata"]["packageId"];
};

export type PluginScriptDescriptor = {
	readonly slug: string;
	readonly name: string;
	readonly entry: string;
	readonly contentHash: string;
	readonly metadata: PluginScriptMetadata;
};

export type PluginSource = {
	readonly manifest: unknown;
	readonly source: PluginSourceFiles;
	readonly catalogs: PluginArchiveCatalogs;
	readonly compiledClient?: PluginClientArtifact;
	readonly compiledScripts?: ReadonlyArray<PluginArchiveCompiledScript>;
};

export type NormalizedPlugin = Omit<PluginRevision, "scripts"> & {
	/** The manifest as its archive, revision or backup records it: what is persisted and hashed. */
	readonly recordedManifest: unknown;
	readonly source: PluginSourceFiles;
	readonly catalogs: PluginArchiveCatalogs;
	readonly compiledClient?: PluginClientArtifact;
	readonly scripts: ReadonlyArray<NormalizedPluginScript>;
};

type PluginOwnership =
	| { readonly ownerId: null; readonly scope: "system" }
	| { readonly scope: "user"; readonly ownerId: string };
