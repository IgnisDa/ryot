import type { AssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import type { ClientPageCompositionIdentity } from "@ryot-io/contract/modules/pages/schemas";
import { pluginDependencyClosure } from "@ryot-io/contract/modules/plugins/dependencies";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { pluginPackageKey } from "@ryot-io/contract/modules/plugins/references";
import type { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { PluginId } from "@ryot-io/contract/schema/brands";
import { isJsonObject, JsonValue } from "@ryot-io/contract/schema/json";
import type { DefinitionSnapshot } from "@ryot-io/definitions/snapshot";
import { CLIENT_PLUGIN_COMPILER_LIMITS } from "@ryot-io/plugin-client-compiler/limits";
import {
	CLIENT_RUNTIME_ARTIFACT_NAME,
	ClientArtifact,
	clientArtifactMetadata,
	clientRuntimeArtifactMetadata,
	isPluginClientArtifactContentType,
} from "@ryot-io/plugin-client-contract";
import { kernelPublicationPage } from "@ryot-io/ryotql-recipes/publication-browse";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { decodeExecutableText } from "@ryot-io/ts-utils/executable-text";
import { canonicalRelativePosixPathIssue } from "@ryot-io/ts-utils/path";
import { Effect, Schema, Stream } from "effect";

import { managedAssetLocatorKey } from "#lib/domain/managed-asset-locators";
import { managedAssetLocators } from "#modules/assets/storage/locators";
import {
	type CapturedClientPageComposition,
	clientPageArtifactHashes,
	composeClientPage,
} from "#modules/pages/preparation/composition";

import type { ValidatedArchiveBinary } from "./archive/archive";
import { archiveError } from "./archive/error";
import type { ArchiveClientArtifact, ArchivePublication } from "./archive/schemas";
import { savedArgumentSources } from "./saved-arguments";

export const kernelPublicationDocument = (
	definitions: DefinitionSnapshot,
): null | RyotQLDocument => {
	const [first, ...rest] = Object.values(definitions.entitySchemas).map((schema) => ({
		browse: null,
		sortTypes: {},
		slug: schema.slug,
		pluginId: schema.pluginId,
	}));
	if (!first) {
		return null;
	}
	const document = kernelPublicationPage({ schemas: [first, ...rest] }).document;
	return { queries: {}, ...(document.parameters ? { parameters: document.parameters } : {}) };
};

export const publicationArguments = (publication: ArchivePublication) =>
	Effect.forEach(
		[
			publication.definition.arguments,
			...(publication.snapshot ? [publication.snapshot.arguments] : []),
		],
		(values) => savedArgumentSources(publication.document, values, true),
	);

export const rewritePublicationAssets = Effect.fn(function* (
	value: unknown,
	locators: ReadonlyMap<string, AssetLocator>,
) {
	const replacements = new Map<string, AssetLocator>();
	for (const locator of managedAssetLocators(value)) {
		const key = managedAssetLocatorKey(locator);
		const replacement = locators.get(key);
		if (!replacement) {
			return yield* archiveError(
				"missing_reference_mapping",
				"Publication asset mapping is incomplete",
			);
		}
		replacements.set(key, replacement);
	}
	const rewrite = (child: JsonValue): JsonValue => {
		if (Array.isArray(child)) {
			return child.map(rewrite);
		}
		if (!isJsonObject(child)) {
			return child;
		}
		if (typeof child["type"] === "string" && typeof child["key"] === "string") {
			const replacement = replacements.get(`${child["type"]}:${child["key"]}`);
			if (replacement) {
				return replacement;
			}
		}
		return Object.fromEntries(Object.entries(child).map(([key, nested]) => [key, rewrite(nested)]));
	};
	const decoded = yield* Schema.decodeUnknownEffect(JsonValue)(value).pipe(
		Effect.mapError((error) => archiveError("invalid_entry", error.message)),
	);
	return rewrite(decoded);
});

export const describeClientArtifact = (artifact: ClientArtifact): ArchiveClientArtifact => ({
	...artifact,
	files: artifact.files.map(({ contents, ...file }) => ({
		...file,
		size: contents.byteLength,
		sha256: sha256Hex(contents),
	})),
});

const validateClientArtifactFiles = Effect.fn(function* (files: ClientArtifact["files"]) {
	for (const file of files) {
		if (
			canonicalRelativePosixPathIssue(file.name) !== null ||
			!isPluginClientArtifactContentType(file.contentType)
		) {
			return yield* archiveError(
				"invalid_entry",
				"Invalid client artifact file",
				"publications.ndjson",
			);
		}
		if (file.contentType.startsWith("text/javascript")) {
			yield* Effect.try({
				try: () => decodeExecutableText(file.contents),
				catch: () =>
					archiveError("invalid_entry", "Invalid client JavaScript", "publications.ndjson"),
			});
		}
	}
	return yield* Effect.void;
});

const readClientArtifactFiles = Effect.fn(function* (
	metadata: ArchiveClientArtifact,
	blobs: ReadonlyMap<string, ValidatedArchiveBinary>,
) {
	let size = 0;
	if (
		metadata.files.length >
		("packageId" in metadata
			? CLIENT_PLUGIN_COMPILER_LIMITS.artifactFileCount
			: CLIENT_PLUGIN_COMPILER_LIMITS.runtimeArtifactFileCount)
	) {
		return yield* archiveError(
			"invalid_entry",
			"Too many client artifact files",
			"publications.ndjson",
		);
	}
	const files = [];
	for (const file of metadata.files) {
		size += file.size;
		const blob = blobs.get(file.sha256);
		if (!blob || blob.size !== file.size || size > CLIENT_PLUGIN_COMPILER_LIMITS.artifactBytes) {
			return yield* archiveError(
				"invalid_entry",
				"Client artifact binary is missing or invalid",
				"publications.ndjson",
			);
		}
		const contents = new Uint8Array(file.size);
		let offset = 0;
		yield* Stream.runForEach(blob.stream, (chunk) =>
			Effect.gen(function* () {
				if (offset + chunk.byteLength > contents.byteLength) {
					return yield* archiveError("checksum_mismatch", "Backup binary size mismatch", blob.path);
				}
				contents.set(chunk, offset);
				offset += chunk.byteLength;
				return yield* Effect.void;
			}),
		);
		if (offset !== file.size || sha256Hex(contents) !== file.sha256) {
			return yield* archiveError(
				"checksum_mismatch",
				"Client artifact binary checksum mismatch",
				blob.path,
			);
		}
		files.push({
			contents,
			name: file.name,
			contentType: file.contentType,
			staticImports: file.staticImports,
		});
	}
	return files;
});

const readClientArtifact = Effect.fn(function* (
	metadata: ArchiveClientArtifact,
	blobs: ReadonlyMap<string, ValidatedArchiveBinary>,
	runtimeName: string | undefined,
) {
	const files = yield* readClientArtifactFiles(metadata, blobs);
	yield* validateClientArtifactFiles(files);
	const artifact = yield* Schema.decodeEffect(ClientArtifact)({ ...metadata, files }).pipe(
		Effect.mapError((error) => archiveError("invalid_entry", error.message)),
	);
	let hash = null;
	if ("packageId" in artifact) {
		hash = clientArtifactMetadata(artifact.packageId, artifact.files, artifact).hash;
	} else if (runtimeName !== undefined) {
		hash = clientRuntimeArtifactMetadata(runtimeName, artifact.files, artifact.imports).hash;
	}
	if (hash !== artifact.hash) {
		return yield* archiveError(
			"checksum_mismatch",
			"Client artifact hash mismatch",
			"publications.ndjson",
		);
	}
	return artifact;
});

export const importPublicationComposition = (
	composition: CapturedClientPageComposition,
	plugins: ReadonlyMap<string, string>,
): CapturedClientPageComposition => {
	const pluginIds = new Map(
		composition.identity.contributors.flatMap((contributor) =>
			contributor.kind === "plugin"
				? [
						[
							contributor.pluginId,
							PluginId.make(plugins.get(pluginPackageKey(contributor)) ?? contributor.pluginId),
						] as const,
					]
				: [],
		),
	);
	const owner = (id: PluginId) => pluginIds.get(id) ?? id;
	const previous = composition.identity;
	const contributors = previous.contributors.map((contributor) =>
		contributor.kind === "plugin"
			? { ...contributor, pluginId: owner(contributor.pluginId) }
			: contributor,
	);
	const common = {
		...previous,
		contributors,
		automaticRegistry: previous.automaticRegistry.map((entry) => ({
			...entry,
			ownerPluginId: owner(PluginId.make(entry.ownerPluginId)),
		})),
	};
	const identity: ClientPageCompositionIdentity =
		previous.application === "page"
			? {
					...common,
					application: "page",
					entry: previous.entry,
					analyticsSections: previous.analyticsSections.map((entry) => ({
						...entry,
						ownerPluginId: owner(entry.ownerPluginId),
					})),
				}
			: { ...common, routes: previous.routes, application: "plugin-route" };
	return { identity, runtimeEntries: composition.runtimeEntries };
};

export const readPublicationComposition = Effect.fn(function* (
	snapshot: NonNullable<ArchivePublication["snapshot"]>,
	blobs: ReadonlyMap<string, ValidatedArchiveBinary>,
) {
	const { composition } = snapshot;
	const pluginRoute = composition.identity.application === "plugin-route";
	const hashes = clientPageArtifactHashes(composition.identity);
	if (
		(!pluginRoute &&
			composition.identity.contributors.some(
				(contributor) => contributor.kind === "plugin" && contributor.scope !== "system",
			)) ||
		composition.artifacts.length !== hashes.length ||
		new Set(composition.artifacts.map(({ hash }) => hash)).size !== hashes.length
	) {
		return yield* archiveError("invalid_entry", "Invalid publication composition artifacts");
	}
	const artifacts: ClientArtifact[] = [];
	for (const hash of hashes) {
		const metadata = composition.artifacts.find((artifact) => artifact.hash === hash);
		if (!metadata) {
			return yield* archiveError("invalid_entry", "Missing publication composition artifact");
		}
		const artifact = yield* readClientArtifact(
			metadata,
			blobs,
			hash === composition.identity.runtimeArtifactHash
				? CLIENT_RUNTIME_ARTIFACT_NAME
				: composition.identity.contributors.flatMap((contributor) =>
						contributor.kind === "kernel-renderer" && contributor.artifactHash === hash
							? [contributor.name]
							: [],
					)[0],
		);
		for (const contributor of composition.identity.contributors) {
			if (
				contributor.kind === "plugin" &&
				contributor.clientArtifactHash === hash &&
				(!("packageId" in artifact) || artifact.packageId !== contributor.packageId)
			) {
				return yield* archiveError("invalid_entry", "Publication artifact owner mismatch");
			}
		}
		artifacts.push(artifact);
	}
	yield* Effect.try({
		catch: () => archiveError("invalid_entry", "Invalid publication composition"),
		try: () =>
			composeClientPage({
				...composition,
				artifacts: new Map(artifacts.map((artifact) => [artifact.hash, artifact])),
			}),
	});
	return artifacts;
});

/**
 * Refuses a plugin-route snapshot whose composition omits the published package or composes a
 * private plugin outside the package's dependencies, as the archived revisions declare them.
 */
export const checkPublishedComposition = Effect.fn(function* (
	publication: Pick<ArchivePublication, "snapshot" | "definition">,
	manifests: ReadonlyMap<string, PluginManifest>,
) {
	const published = publication.definition.page;
	const identity = publication.snapshot?.composition.identity;
	if (published.kind !== "plugin-route" || !identity) {
		return yield* Effect.void;
	}
	const closure = pluginDependencyClosure(published, (key) => {
		const manifest = manifests.get(key);
		return manifest ? (manifest.dependencies ?? {}) : null;
	});
	const plugins = identity.contributors.flatMap((contributor) =>
		contributor.kind === "plugin" ? [contributor] : [],
	);
	if (
		identity.application !== "plugin-route" ||
		!plugins.some(
			(plugin) => plugin.scope === published.scope && plugin.packageId === published.packageId,
		) ||
		plugins.some((plugin) => plugin.scope === "user" && !closure.has(pluginPackageKey(plugin)))
	) {
		return yield* archiveError(
			"invalid_entry",
			"Backup publication composition does not match its plugin",
		);
	}
	return yield* Effect.void;
});
