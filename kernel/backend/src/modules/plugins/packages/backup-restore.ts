import { unknownToMessage } from "@ryot-io/contract/errors";
import { findDependencyCycle } from "@ryot-io/contract/modules/plugins/dependencies";
import { pluginPackageKey } from "@ryot-io/contract/modules/plugins/references";
import type { PluginPackageId, UserId } from "@ryot-io/contract/schema/brands";
import {
	buildDefinitionSnapshot,
	type DefinitionSnapshot,
	definitionSourceFromSnapshot,
} from "@ryot-io/definitions/snapshot";
import { mergeManifestDefinitions } from "@ryot-io/definitions/source";
import {
	PLUGIN_SOURCE_MANIFEST_ENTRY,
	pluginSourceHash,
	type PluginSourceTree,
	pluginSourceTreeIssues,
} from "@ryot-io/plugin-archive/source";
import { Context, Effect, Layer, Stream } from "effect";

import { archiveError } from "#modules/backups/archive/error";
import type { ArchivePrivatePlugin } from "#modules/backups/archive/schemas";
import { DefinitionRepository } from "#modules/definitions/repository";
import { JobQueue } from "#platform/jobs/queue";
import type { PluginWorkspaceOrigin } from "#schema/tables/core";

import { PluginPendingActivationRepository } from "../activations/repository";
import { queueStaleBuildRebuild } from "../builds/rebuild-queue";
import { PluginWorkspaceBuildJob } from "../workspaces/build-queue";
import { PluginWorkspaceRepository } from "../workspaces/repository";
import { PluginIngestionLock } from "./ingestion-lock";
import { checkedPluginSource, checkPluginSource, normalizePluginPackage } from "./pipeline";
import { PluginRepository } from "./repository";
import type { NormalizedPlugin } from "./types";
import {
	validatePluginExecutableScripts,
	validatePluginManifestPolicy,
	validatePluginManifestReferences,
	validatePluginScriptEntries,
} from "./validation";

type PreparedBackupPrivatePlugin = ArchivePrivatePlugin & { readonly normalized: NormalizedPlugin };

const invalidWorkspace = (message: string) =>
	archiveError("invalid_entry", message, "plugin-workspaces.ndjson");

const asInvalidBackup = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
	effect.pipe(Effect.mapError((error) => archiveError("invalid_entry", unknownToMessage(error))));

export class PluginBackupRestore extends Context.Service<PluginBackupRestore>()(
	"@ryot-io/kernel-backend/modules/plugins/packages/backup-restore/PluginBackupRestore",
	{
		make: Effect.gen(function* () {
			const plugins = yield* PluginRepository;
			const pendingActivations = yield* PluginPendingActivationRepository;
			const definitions = yield* DefinitionRepository;
			const jobs = yield* JobQueue;
			const workspaces = yield* PluginWorkspaceRepository;
			const ingestionLock = yield* PluginIngestionLock;

			const prepare = Effect.fn("PluginBackupRestore.prepare")(function* (
				packages: ReadonlyArray<ArchivePrivatePlugin>,
			) {
				const keys = new Set<string>();
				const packageIds = new Set<string>();
				const prepared: PreparedBackupPrivatePlugin[] = [];
				for (const item of packages) {
					if (
						keys.has(item.key) ||
						packageIds.has(item.packageId) ||
						item.key !== pluginPackageKey({ scope: "user", packageId: item.packageId })
					) {
						return yield* archiveError(
							"invalid_entry",
							"Backup contains duplicate private plugin identity",
						);
					}
					keys.add(item.key);
					packageIds.add(item.packageId);
					const { manifest } = item;
					if (
						manifest.metadata.packageId !== item.packageId ||
						manifest.metadata.version !== item.version
					) {
						return yield* archiveError(
							"invalid_entry",
							"Backup private plugin metadata is inconsistent",
						);
					}
					if (
						pluginSourceTreeIssues(item.source).length > 0 ||
						item.source[PLUGIN_SOURCE_MANIFEST_ENTRY] === undefined
					) {
						return yield* archiveError("invalid_entry", "Backup private plugin source is invalid");
					}
					const sourceHash = pluginSourceHash(item.source);
					const source = {
						catalogs: item.catalogs,
						manifest: item.recordedManifest,
						compiledScripts: item.compiledScripts,
						source: { hash: sourceHash, files: item.source },
						...(item.compiledClient ? { compiledClient: item.compiledClient } : {}),
					};
					const normalizedSource = checkedPluginSource(
						manifest,
						source,
						yield* asInvalidBackup(checkPluginSource(manifest, { ...source, sourceHash })),
					);
					if (normalizedSource.contentHash !== item.contentHash) {
						return yield* archiveError(
							"invalid_entry",
							"Backup private plugin source hash is invalid",
						);
					}
					yield* asInvalidBackup(
						validatePluginManifestPolicy(manifest, { scope: "user", systemPackageIds: new Set() }),
					);
					yield* asInvalidBackup(validatePluginScriptEntries(manifest));
					const normalized = normalizePluginPackage(normalizedSource);
					yield* asInvalidBackup(validatePluginExecutableScripts(normalized));
					prepared.push({ ...item, manifest, normalized });
				}
				for (const candidate of prepared) {
					yield* asInvalidBackup(validatePluginManifestReferences(candidate.normalized.manifest));
				}
				const declared = new Map([
					...(yield* plugins.listActiveSystemPlugins()).map(
						({ manifest, packageId }) =>
							[
								pluginPackageKey({ packageId, scope: "system" }),
								manifest.dependencies ?? {},
							] as const,
					),
					...prepared.map(({ key, manifest }) => [key, manifest.dependencies ?? {}] as const),
				]);
				for (const { packageId } of prepared) {
					if (
						findDependencyCycle({ packageId, scope: "user" }, (key) => declared.get(key) ?? null)
					) {
						return yield* archiveError(
							"invalid_entry",
							"Backup private plugin dependencies form a cycle",
						);
					}
				}
				return prepared;
			});

			/** Restores each package as its plugin's active revision, discarding any activation pending over it. */
			const persist = Effect.fn("PluginBackupRestore.persist")(function* (
				userId: UserId,
				prepared: ReadonlyArray<PreparedBackupPrivatePlugin>,
			) {
				const pluginIdByKey = new Map<string, string>();
				yield* plugins.lockIngestionForUser(userId);
				for (const item of prepared) {
					const pluginId = yield* plugins.persist(item.normalized, {
						scope: "user",
						ownerId: userId,
					});
					yield* pendingActivations.deleteForPlugin(pluginId);
					pluginIdByKey.set(item.key, pluginId);
				}
				yield* queueStaleBuildRebuild(
					jobs,
					prepared.map(({ manifest }) => manifest.ryotRelease),
				);
				return pluginIdByKey;
			});

			/**
			 * Restores a workspace: the draft of a plugin the backup restored, or of one it reserves as
			 * `pending`. A draft that is not its plugin's active source builds after the restore commits.
			 */
			const restoreWorkspace = Effect.fn("PluginBackupRestore.restoreWorkspace")(function* (
				userId: UserId,
				workspace: {
					readonly tree: PluginSourceTree;
					readonly packageId: PluginPackageId;
					readonly origin: PluginWorkspaceOrigin;
				},
				pluginIdByKey: ReadonlyMap<string, string>,
				reservedPackageIds: ReadonlySet<string>,
			) {
				const restoredId = pluginIdByKey.get(
					pluginPackageKey({ scope: "user", packageId: workspace.packageId }),
				);
				if (restoredId === undefined && reservedPackageIds.has(workspace.packageId)) {
					return yield* invalidWorkspace("Backup plugin workspace identity is reserved");
				}
				const pluginId =
					restoredId ??
					(yield* plugins.reservePrivatePlugin({
						ownerId: userId,
						packageId: workspace.packageId,
					}));
				if (pluginId === null) {
					return yield* invalidWorkspace("Backup plugin workspace identity is taken");
				}
				const restored = yield* workspaces.createRestored({
					pluginId,
					ownerUserId: userId,
					tree: workspace.tree,
					origin: workspace.origin,
				});
				if (!restored.built) {
					yield* jobs
						.enqueue(PluginWorkspaceBuildJob, {
							userId,
							pluginId,
							draftRevision: restored.draftRevision,
						})
						.pipe(Effect.catchTag("SchemaError", Effect.die));
				}
				return pluginId;
			});

			/**
			 * Restores the archive's workspaces, then gives each restored plugin the archive has none for a
			 * workspace from its source.
			 */
			const restoreWorkspaces = Effect.fn("PluginBackupRestore.restoreWorkspaces")(function* <E, R>(
				userId: UserId,
				prepared: ReadonlyArray<PreparedBackupPrivatePlugin>,
				pluginIdByKey: ReadonlyMap<string, string>,
				archived: Stream.Stream<Parameters<typeof restoreWorkspace>[1], E, R>,
			) {
				const restored = new Set<string>();
				const reserved = yield* ingestionLock.reservedSystemPackageIds();
				yield* Stream.runForEach(archived, (workspace) =>
					Effect.map(restoreWorkspace(userId, workspace, pluginIdByKey, reserved), (pluginId) => {
						restored.add(pluginId);
					}),
				);
				for (const item of prepared) {
					if (!restored.has(pluginIdByKey.get(item.key) ?? "")) {
						yield* restoreWorkspace(
							userId,
							{ origin: "user", tree: item.source, packageId: item.packageId },
							pluginIdByKey,
							reserved,
						);
					}
				}
			});

			const buildDefinitions = Effect.fn("PluginBackupRestore.buildDefinitions")(function* (
				prepared: ReadonlyArray<PreparedBackupPrivatePlugin>,
				pluginIdByKey: ReadonlyMap<string, string>,
			) {
				const global = definitionSourceFromSnapshot(yield* definitions.getGlobalSnapshot);
				const candidates: Array<Parameters<typeof mergeManifestDefinitions>[1][number]> = [];
				for (const item of prepared) {
					const id = pluginIdByKey.get(item.key);
					if (!id) {
						return yield* archiveError(
							"invalid_entry",
							"Backup private plugin mapping is incomplete",
						);
					}
					candidates.push({ id, manifest: item.normalized.manifest });
				}
				return yield* Effect.try({
					catch: (error) => archiveError("invalid_entry", unknownToMessage(error)),
					try: (): DefinitionSnapshot =>
						buildDefinitionSnapshot(mergeManifestDefinitions(global, candidates)),
				});
			});

			return {
				persist,
				prepare,
				buildDefinitions,
				restoreWorkspaces,
				lockIngestionForUser: plugins.lockIngestionForUser,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(
			Layer.merge(PluginPendingActivationRepository.layer, PluginWorkspaceRepository.layer),
		),
	);
}
