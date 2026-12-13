import { expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import type { PublicationDefinition } from "@ryot-io/contract/modules/publications/schemas";
import {
	AssistantToolCallId,
	PluginId,
	PluginPackageId,
	PluginRevisionId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { fixtureManifest, manifestCatalogs } from "@ryot-io/contract/testing";
import { kernelDefinitionSource } from "@ryot-io/definitions/kernel-definitions";
import type { PluginSourceTree } from "@ryot-io/plugin-archive/source";
import {
	CLIENT_RUNTIME_ARTIFACT_NAME,
	clientArtifactFile,
	clientRuntimeArtifactMetadata,
} from "@ryot-io/plugin-client-contract";
import { column, document, field, rows, table } from "@ryot-io/ryotql";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { and, eq } from "drizzle-orm";
import { Effect, FileSystem, Layer, Schema, Stream } from "effect";

import { LifecycleWriteGuard } from "#modules/accounts/auth/lifecycle-write-guard";
import { AuthRepository } from "#modules/accounts/auth/repository";
import { ManagedAssetsService } from "#modules/assets/storage/managed-assets";
import { ObjectStorageService } from "#modules/assets/storage/object-storage";
import { UploadIntentsService } from "#modules/assets/uploads/intents";
import { AutomationsRepository } from "#modules/automations/repository";
import { DefinitionRepository } from "#modules/definitions/repository";
import { FoldMarks } from "#modules/derived-values/marks";
import { ClientArtifactsRepository } from "#modules/pages/bundles/repository";
import { pluginRoutePublicationComposition } from "#modules/pages/preparation/fixtures.test-support";
import { PluginSourceBuilder } from "#modules/plugins/builds/builder";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import { PluginInstallationRepository } from "#modules/plugins/installations/repository";
import { privatePluginServiceLayer } from "#modules/plugins/installations/service.test-support";
import { PluginBackupRestoreLive } from "#modules/plugins/layer";
import { fixtureClientArtifact, recordedAsBuilt } from "#modules/plugins/source.test-support";
import { runPluginWorkspaceBuild } from "#modules/plugins/workspaces/build-job";
import { PluginWorkspaceBuildJob } from "#modules/plugins/workspaces/build-queue";
import { PluginWorkspaceRepository } from "#modules/plugins/workspaces/repository";
import { PluginWorkspaceService } from "#modules/plugins/workspaces/service";
import { SavedViewsRepository } from "#modules/saved-views/repository";
import { DatabaseSession } from "#platform/db/session";
import { HmacSigner } from "#platform/storage/hmac-signer";
import { LocalStorageService } from "#platform/storage/local-storage";
import { S3Service } from "#platform/storage/s3";
import { SignedTickets } from "#platform/storage/signed-tickets";
import { TransientValues } from "#platform/transient-values";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer } from "#testing/effect";

import { provisionAccount } from "./account.test-support";
import { validateArchiveStream } from "./archive/archive";
import { ExportBackupOperations, ExportBackupOperationsLive } from "./export/job";
import { BackupExportSnapshotLive, BackupRestoreWriterLive } from "./layer";
import { BackupAccountCleanliness } from "./restore/account-cleanliness";
import {
	BackupRestoreError,
	RestoreBackupOperations,
	RestoreBackupOperationsLive,
} from "./restore/job";
import { BackupsRepository } from "./runs/repository";
import { BackupStaging } from "./staging";

const owner = UserId.make("owner");
const recipient = UserId.make("recipient");
const manifestEntry = "manifest/plugin.ts";
const localTempDir = `/tmp/ryot-backup-workspaces-${crypto.randomUUID()}`;
const text = (value: string) => new TextEncoder().encode(value);

const manifests = new Map<string, PluginManifest>();
let exported = new Uint8Array();

/** A draft whose manifest module the test builder builds into `manifest`. */
const sourceOf = (manifest: PluginManifest): PluginSourceTree => {
	const token = `manifest-${manifests.size}`;
	manifests.set(token, manifest);
	return { [manifestEntry]: text(token) };
};

const subject = table("entity", "fixture-entity");
const namesQueries = document({
	items: rows(subject, { fields: [field("name", column(subject, "name"))] }),
});
const draftManifest = (slug: string): PluginManifest => ({
	...fixtureManifest(PluginPackageId.make(`owner/${slug}`)),
	hooks: [],
	scripts: [],
	signalSchemas: [],
	client: {
		homeView: null,
		routes: { "/": "home" },
		exports: {
			home: {
				kind: "page",
				entry: "client/home.tsx",
				settingsSchema: { fields: {} },
				automaticEntityPresentations: false,
			},
		},
	},
	queries: {
		names: {
			title: "Names",
			kind: "document",
			description: "Names",
			document: {
				...namesQueries,
				parameters: {
					fields: {
						label: { type: "string", description: "Label", label: { key: "test.fixture" } },
					},
				},
			},
		},
	},
});

const uploads = Layer.mergeAll(
	Layer.succeed(
		PluginSourceBuilder,
		PluginSourceBuilder.of({
			build: ({ tree }) => {
				const manifest = manifests.get(new TextDecoder().decode(tree[manifestEntry]));
				assert(manifest?.client);
				return Effect.succeed({
					warnings: [],
					dependencySources: [],
					pluginPackage: recordedAsBuilt({
						manifest,
						compiledScripts: [],
						catalogs: manifestCatalogs(manifest, { "test.fixture": "Draft" }),
						compiledClient: fixtureClientArtifact(manifest.metadata.packageId, manifest.client),
					}),
				});
			},
		}),
	),
	Layer.mock(UploadIntentsService)({}),
	Layer.mock(ObjectStorageService, {
		deleteObject: () => Effect.void,
		openObject: () => Effect.succeed(Stream.make(exported)),
		permanentStorageProvider: Effect.succeed("local" as const),
		writeObject: (_locator, stream) =>
			Stream.runCollect(stream).pipe(
				Effect.map((chunks) => {
					exported = Buffer.concat([...chunks]);
				}),
				Effect.orDie,
			),
	}),
);

const testLayer = Layer.mergeAll(
	ExportBackupOperationsLive.pipe(Layer.provide(BackupExportSnapshotLive)),
	RestoreBackupOperationsLive.pipe(
		Layer.provide(
			Layer.mergeAll(
				BackupRestoreWriterLive,
				PluginBackupRestoreLive,
				FoldMarks.layer,
				Layer.mock(ManagedAssetsService)({}),
				BackupAccountCleanliness.layer.pipe(
					Layer.provide(
						Layer.mergeAll(
							AuthRepository.layer,
							DefinitionRepository.layer,
							SavedViewsRepository.layer,
							AutomationsRepository.layer,
							PluginInstallationRepository.layer,
						),
					),
				),
			),
		),
	),
).pipe(
	Layer.provideMerge(
		Layer.mergeAll(BackupStaging.layer, BackupsRepository.layer, AutomationsRepository.layer),
	),
	Layer.provideMerge(
		Layer.mergeAll(
			LifecycleWriteGuard.layer,
			S3Service.layer,
			TransientValues.layer,
			Layer.merge(LocalStorageService.layer, SignedTickets.layer).pipe(
				Layer.provideMerge(HmacSigner.layer),
			),
		),
	),
	Layer.provideMerge(
		PluginWorkspaceService.layer.pipe(Layer.provideMerge(privatePluginServiceLayer(uploads))),
	),
	Layer.provideMerge(
		Layer.merge(makeAppConfigLayer({ fileStorage: { localTempDir } }), BunServices.layer),
	),
);

const actorOf = (userId: UserId) => ({ userId, kind: "assistant" }) as const;

const createDraft = (userId: UserId, slug: string) =>
	Effect.flatMap(PluginWorkspaceService, (service) =>
		service.create(actorOf(userId), { slug, tree: sourceOf(draftManifest(slug)) }),
	);

const buildAndActivate = (pluginId: string, draftRevision: number) =>
	Effect.gen(function* () {
		const service = yield* PluginWorkspaceService;
		const built = yield* service.build(owner, { pluginId, draftRevision });
		assert(built.build.status === "built");
		const review = yield* service.review(owner, { pluginId, draftRevision });
		yield* service.activate(owner, {
			pluginId,
			draftRevision,
			approver: true,
			approved: review === null ? undefined : { impact: review.impact, changes: review.changes },
		});
	});

const exportOwner = Effect.fnUntraced(function* () {
	const runs = yield* BackupsRepository;
	const run = yield* runs.createRun({ userId: owner, kind: "export" });
	assert(run);
	const operations = yield* ExportBackupOperations;
	assert(yield* operations.begin({ userId: owner, runId: run.id }));
	yield* operations.build({ userId: owner, runId: run.id });
});

const restoreInto = Effect.fnUntraced(function* (userId: UserId) {
	yield* provisionAccount(userId);
	const runs = yield* BackupsRepository;
	const run = yield* runs.createRun({ userId, kind: "restore" });
	assert(run);
	assert(yield* runs.markRunRunning({ userId, runId: run.id }));
	yield* (yield* RestoreBackupOperations).restore(
		{ userId, runId: run.id, uploadToken: "exported" },
		{ key: "exported", intentId: "exported" },
	);
});

const workspaceOf = (userId: UserId, packageId: PluginPackageId) =>
	Effect.gen(function* () {
		const [row] = yield* (yield* DatabaseSession).run((db) =>
			db
				.select({
					pluginId: tables.plugin.id,
					status: tables.plugin.status,
					origin: tables.pluginWorkspace.origin,
					activeRevisionId: tables.plugin.activeRevisionId,
					draftRevision: tables.pluginWorkspace.draftRevision,
					builtRevisionId: tables.pluginWorkspace.builtRevisionId,
					builtDraftRevision: tables.pluginWorkspace.builtDraftRevision,
				})
				.from(tables.pluginWorkspace)
				.innerJoin(tables.plugin, eq(tables.plugin.id, tables.pluginWorkspace.pluginId))
				.where(and(eq(tables.plugin.ownerId, userId), eq(tables.plugin.packageId, packageId))),
		);
		assert(row);
		return { ...row, tree: yield* (yield* PluginWorkspaceRepository).readTree(row.pluginId) };
	});

const decodeBuildPayload = Schema.decodeUnknownEffect(
	Schema.toCodecJson(PluginWorkspaceBuildJob.payload),
);

const queuedBuilds = (userId: UserId) =>
	Effect.gen(function* () {
		const jobs = yield* (yield* DatabaseSession).run((db) =>
			db
				.select({ payload: tables.job.payload })
				.from(tables.job)
				.where(
					and(eq(tables.job.kind, PluginWorkspaceBuildJob.name), eq(tables.job.status, "queued")),
				),
		);
		const payloads = yield* Effect.forEach(jobs, ({ payload }) => decodeBuildPayload(payload));
		return payloads.filter((payload) => payload.userId === userId);
	});

layer(testLayer)((test) => {
	test.effect(
		"round-trips drafts, plugin route publications, assistant history and provider without draft previews or captures, building restored drafts after commit",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				yield* session.transaction(
					(yield* DefinitionRepository).replaceKernelDefinitions(kernelDefinitionSource()),
				);
				const service = yield* PluginWorkspaceService;
				const edited = yield* createDraft(owner, "edited");
				yield* buildAndActivate(edited.pluginId, 1);
				const editedTree = {
					...sourceOf(draftManifest("edited")),
					"shared/names.ts": text("export const names = [];\n"),
				};
				yield* service.writeFiles(actorOf(owner), {
					files: editedTree,
					expectedDraftRevision: 1,
					pluginId: edited.pluginId,
				});
				const pending = yield* createDraft(owner, "pending");
				const unchanged = yield* createDraft(owner, "unchanged");
				yield* buildAndActivate(unchanged.pluginId, 1);
				const definition: PublicationDefinition = {
					mode: "live",
					visitorParameters: ["label"],
					arguments: { label: "Shared" },
					page: { path: "/", scope: "user", kind: "plugin-route", packageId: unchanged.packageId },
				};
				const snapshotDefinition: PublicationDefinition = {
					...definition,
					arguments: {},
					mode: "snapshot",
					visitorParameters: [],
				};
				const runtimeFile = clientArtifactFile({
					path: "bootstrap.js",
					bytes: text("export {};"),
					contentType: "text/javascript; charset=utf-8",
				});
				const runtime = {
					...clientRuntimeArtifactMetadata(CLIENT_RUNTIME_ARTIFACT_NAME, [runtimeFile]),
					files: [runtimeFile],
				};
				yield* (yield* ClientArtifactsRepository).persistClientArtifact(runtime);
				const published = (yield* (yield* PluginRuntimeResolver).listPluginsAvailableToUser(
					owner,
					true,
				)).find(({ packageId }) => packageId === unchanged.packageId);
				assert(published?.clientArtifactHash);
				const snapshot = {
					settings: {},
					arguments: {},
					document: namesQueries,
					composition: yield* pluginRoutePublicationComposition(
						{ ...published, health: "ready" },
						"home",
						runtime.hash,
					),
					result: {
						data: {
							items: {
								type: "rows" as const,
								items: [{ name: "Captured" }],
								pageInfo: { limit: 20, hasMore: false, nextCursor: null },
							},
						},
					},
				};
				const { activeRevisionId } = yield* workspaceOf(owner, unchanged.packageId);
				assert(activeRevisionId);
				const conversationId = "preview-conversation";
				const turnId = "preview-turn";
				yield* session.run((db) =>
					Effect.all([
						db
							.insert(tables.assistantConversation)
							.values({ userId: owner, nextSequence: 2, title: "Tracker", id: conversationId }),
						db
							.insert(tables.assistantTurn)
							.values({
								id: turnId,
								userId: owner,
								conversationId,
								status: "completed",
								text: "Build a tracker",
								requestId: "preview-request",
							}),
						db.insert(tables.assistantMessage).values({
							turnId,
							round: 1,
							sequence: 1,
							userId: owner,
							conversationId,
							role: "assistant",
							id: "preview-message",
							parts: [
								{
									kind: "reasoning",
									text: "Build first.",
									replay: {
										capture: null,
										binding: "binding",
										block: { signature: "signed", format: "anthropic" },
									},
								},
								{ kind: "text", text: "Built it." },
								{ kind: "tool-call-slot", toolCallId: AssistantToolCallId.make("unrecorded") },
								{
									draftRevision: 1,
									kind: "plugin-preview",
									pluginId: PluginId.make(unchanged.pluginId),
									revisionId: PluginRevisionId.make(activeRevisionId),
								},
							],
						}),
					]),
				);
				yield* session.run((db) =>
					db.insert(tables.publication).values([
						{
							definition,
							userId: owner,
							icon: "share",
							title: "Tracker",
							description: null,
							showOwnerName: false,
						},
						{
							snapshot,
							userId: owner,
							icon: "share",
							description: null,
							showOwnerName: false,
							title: "Tracker snapshot",
							definition: snapshotDefinition,
						},
					]),
				);
				yield* session.run((db) =>
					Effect.all([
						db
							.insert(tables.assistantProvider)
							.values({
								userId: owner,
								model: "vision",
								api: "anthropic",
								imageInput: true,
								baseUrl: "https://provider.test/v1",
							}),
						db
							.insert(tables.pluginWorkspaceCapture)
							.values({
								width: 1,
								height: 1,
								layout: "full",
								draftRevision: 1,
								revisionId: activeRevisionId,
								pluginId: unchanged.pluginId,
								contents: Buffer.from("capture"),
							}),
					]),
				);
				yield* exportOwner();

				const fs = yield* FileSystem.FileSystem;
				yield* fs.makeDirectory(localTempDir, { recursive: true });
				const archive = yield* validateArchiveStream(Stream.make(exported), {
					directory: localTempDir,
				});
				const workspaces = Array.from(
					yield* Stream.runCollect(archive.sections["plugin-workspaces.ndjson"].read()),
				);
				const filesOf = (packageId: string) =>
					workspaces.find(({ packageKey }) => packageKey.includes(packageId))?.files;
				expect(workspaces).toHaveLength(3);
				expect(filesOf(unchanged.packageId)).toBe("active-source");
				expect(filesOf(pending.packageId)).toHaveLength(1);
				expect(filesOf(edited.packageId)).toHaveLength(2);
				const publications = Array.from(
					yield* Stream.runCollect(archive.sections["publications.ndjson"].read()),
				);
				const publication = publications.find(({ title }) => title === "Tracker");
				expect(publication?.definition).toEqual(definition);
				expect(Object.keys(publication?.document.queries ?? {})).toEqual(['["names","items"]']);
				expect(
					publications
						.find(({ title }) => title === "Tracker snapshot")
						?.snapshot?.composition.artifacts.map(({ hash }) => hash)
						.sort(),
				).toEqual([published.clientArtifactHash, runtime.hash].sort());

				yield* restoreInto(recipient);
				const restoredEdited = yield* workspaceOf(recipient, edited.packageId);
				const restoredPending = yield* workspaceOf(recipient, pending.packageId);
				const restoredUnchanged = yield* workspaceOf(recipient, unchanged.packageId);
				expect(restoredEdited).toMatchObject({
					status: "active",
					draftRevision: 1,
					origin: "assistant",
					builtRevisionId: null,
				});
				expect(restoredEdited.tree).toEqual(editedTree);
				expect(restoredPending).toMatchObject({
					draftRevision: 1,
					status: "pending",
					builtRevisionId: null,
					activeRevisionId: null,
				});
				expect(restoredUnchanged).toMatchObject({
					status: "active",
					draftRevision: 1,
					builtDraftRevision: 1,
					builtRevisionId: restoredUnchanged.activeRevisionId,
				});
				const restoredPublications = yield* session.run((db) =>
					db
						.select({
							title: tables.publication.title,
							snapshot: tables.publication.snapshot,
							definition: tables.publication.definition,
						})
						.from(tables.publication)
						.where(eq(tables.publication.userId, recipient)),
				);
				expect(restoredPublications.find(({ title }) => title === "Tracker")?.definition).toEqual(
					definition,
				);
				const restoredSnapshot = restoredPublications.find(
					({ title }) => title === "Tracker snapshot",
				);
				expect(restoredSnapshot?.definition).toEqual(snapshotDefinition);
				expect(restoredSnapshot?.snapshot?.result).toEqual(snapshot.result);
				expect(
					restoredSnapshot?.snapshot?.composition.identity.contributors.flatMap((contributor) =>
						contributor.kind === "plugin"
							? [[contributor.pluginId, contributor.clientArtifactHash]]
							: [],
					),
				).toEqual([[restoredUnchanged.pluginId, published.clientArtifactHash]]);

				expect(
					yield* session.run((db) =>
						db
							.select({
								round: tables.assistantMessage.round,
								parts: tables.assistantMessage.parts,
							})
							.from(tables.assistantMessage)
							.where(eq(tables.assistantMessage.userId, recipient)),
					),
				).toEqual([
					{
						round: 1,
						parts: [
							{ replay: null, kind: "reasoning", text: "Build first." },
							{ kind: "text", text: "Built it." },
						],
					},
				]);

				expect(
					yield* session.run((db) =>
						db
							.select({
								api: tables.assistantProvider.api,
								model: tables.assistantProvider.model,
								imageInput: tables.assistantProvider.imageInput,
							})
							.from(tables.assistantProvider)
							.where(eq(tables.assistantProvider.userId, recipient)),
					),
				).toEqual([{ model: "vision", api: "anthropic", imageInput: true }]);
				expect(
					yield* session.run((db) =>
						db
							.select({ id: tables.pluginWorkspaceCapture.id })
							.from(tables.pluginWorkspaceCapture)
							.where(eq(tables.pluginWorkspaceCapture.pluginId, restoredUnchanged.pluginId)),
					),
				).toEqual([]);

				const builds = yield* queuedBuilds(recipient);
				expect(builds.map(({ pluginId }) => pluginId).sort()).toEqual(
					[restoredEdited.pluginId, restoredPending.pluginId].sort(),
				);
				yield* Effect.forEach(builds, (payload) => runPluginWorkspaceBuild(payload));
				const resolver = yield* PluginRuntimeResolver;
				for (const restored of [restoredEdited, restoredPending]) {
					const workspace = yield* (yield* PluginWorkspaceRepository).find({
						ownerUserId: recipient,
						pluginId: restored.pluginId,
					});
					assert(workspace?.builtRevisionId);
					expect(workspace.builtDraftRevision).toBe(1);
					expect(
						yield* resolver.findDraftPlugin({
							draftRevision: 1,
							userId: recipient,
							pluginId: restored.pluginId,
							revisionId: workspace.builtRevisionId,
						}),
					).toMatchObject({ scope: "user", id: restored.pluginId });
				}
			}).pipe(Effect.scoped),
		testTimeout,
	);

	test.effect(
		"refuses a plugin route snapshot that composes an unrelated private plugin",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const [stored] = yield* session.run((db) =>
					db
						.select({ id: tables.publication.id, snapshot: tables.publication.snapshot })
						.from(tables.publication)
						.where(
							and(
								eq(tables.publication.userId, owner),
								eq(tables.publication.title, "Tracker snapshot"),
							),
						),
				);
				const frozen = stored?.snapshot;
				assert(stored && frozen);
				const { composition } = frozen;
				const [published] = composition.identity.contributors;
				assert(published?.kind === "plugin");
				const unrelated = (yield* (yield* PluginRuntimeResolver).listPluginsAvailableToUser(
					owner,
					true,
				)).find(({ scope, packageId }) => scope === "user" && packageId !== published.packageId);
				assert(unrelated?.clientArtifactHash);
				const contributors = [
					...composition.identity.contributors,
					{
						...published,
						packageId: unrelated.packageId,
						contentHash: unrelated.contentHash,
						pluginId: PluginId.make(unrelated.id),
						revisionId: unrelated.pluginRevisionId,
						clientArtifactHash: unrelated.clientArtifactHash,
					},
				];
				yield* session.run((db) =>
					db
						.update(tables.publication)
						.set({
							snapshot: {
								...frozen,
								composition: {
									...composition,
									identity: { ...composition.identity, contributors },
								},
							},
						})
						.where(eq(tables.publication.id, stored.id)),
				);
				yield* session.run((db) =>
					db
						.update(tables.backupRun)
						.set({ status: "completed" })
						.where(eq(tables.backupRun.userId, owner)),
				);
				yield* exportOwner();
				expect(yield* Effect.flip(restoreInto(UserId.make("tampered")))).toMatchObject({
					failure: { issue: "invalid-entry", code: "archive-invalid" },
				});
			}),
		testTimeout,
	);

	test.effect(
		"refuses to restore into an account with a plugin draft",
		() =>
			Effect.gen(function* () {
				const drafter = UserId.make("drafter");
				yield* provisionAccount(drafter);
				yield* createDraft(drafter, "unsaved");
				const run = yield* (yield* BackupsRepository).createRun({
					userId: drafter,
					kind: "restore",
				});
				assert(run);
				const error = yield* Effect.flip(
					(yield* RestoreBackupOperations).begin({
						runId: run.id,
						userId: drafter,
						uploadToken: "exported",
					}),
				);
				expect(error).toEqual(
					new BackupRestoreError({
						failure: { category: "plugin-drafts", code: "account-not-clean" },
					}),
				);
			}),
		testTimeout,
	);
});
