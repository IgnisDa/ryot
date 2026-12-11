import { expect } from "bun:test";

import { BunFileSystem } from "@effect/platform-bun";
import { encodeEntitySourceReference } from "@ryot-io/contract/modules/ryotql/entity-source";
import {
	BackupRunId,
	EntityId,
	PluginId,
	PluginPackageId,
	PublicationId,
	SavedViewId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { kernelDefinitionSource } from "@ryot-io/definitions/kernel-definitions";
import { kernelPublicationRenderer } from "@ryot-io/kernel-renderers";
import {
	CLIENT_RUNTIME_ARTIFACT_NAME,
	clientArtifactFile,
	clientArtifactMetadata,
	clientRuntimeArtifactMetadata,
} from "@ryot-io/plugin-client-contract";
import { column, document, field, rows, table } from "@ryot-io/ryotql";
import { assert } from "@ryot-io/testing/assert";
import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Effect, FileSystem, Layer, Result, Stream } from "effect";

import { AuthRepository } from "#modules/accounts/auth/repository";
import { ManagedAssetsService } from "#modules/assets/storage/managed-assets";
import { AutomationsRepository } from "#modules/automations/repository";
import { DefinitionRepository } from "#modules/definitions/repository";
import { TranslationsRepository } from "#modules/entities/localization/repository";
import { EntitiesRepository } from "#modules/entities/repository";
import { EventsRepository } from "#modules/events/repository";
import { IntegrationsRepository } from "#modules/integrations/repository";
import { ClientArtifactsRepository } from "#modules/pages/bundles/repository";
import { publicationComposition } from "#modules/pages/preparation/fixtures.test-support";
import { PluginInstallationRepository } from "#modules/plugins/installations/repository";
import { revisionDatabaseLayer } from "#modules/plugins/packages/revision.test-support";
import type { PublicationSnapshot } from "#modules/publications/model";
import { RelationshipsRepository } from "#modules/relationships/repository";
import { SavedViewsRepository } from "#modules/saved-views/repository";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer } from "#testing/effect";

import { createArchiveStream, validateArchiveStream } from "./archive/archive";
import { collectExportFixtureRecords } from "./archive/archive.test-support";
import { BackupExportSnapshot } from "./export/snapshot";
import { BackupRestoreWriterLive } from "./layer";
import { BackupRestoreWriter } from "./restore/writer";
import { BackupStaging } from "./staging";

const dependencies = Layer.mergeAll(
	BackupStaging.layer,
	AuthRepository.layer,
	AutomationsRepository.layer,
	EntitiesRepository.layer,
	EventsRepository.layer,
	IntegrationsRepository.layer,
	PluginInstallationRepository.layer,
	RelationshipsRepository.layer,
	SavedViewsRepository.layer,
	TranslationsRepository.layer,
).pipe(Layer.provide(makeAppConfigLayer()));
const capturedAssetBytes = new TextEncoder().encode("captured-asset");
const capturedAssetHash = sha256Hex(capturedAssetBytes);
const services = Layer.mergeAll(
	BackupExportSnapshot.layer,
	BackupRestoreWriterLive,
	ClientArtifactsRepository.layer,
).pipe(
	Layer.provideMerge(dependencies),
	Layer.provideMerge(revisionDatabaseLayer),
	Layer.provideMerge(BunFileSystem.layer),
	Layer.provide(
		Layer.mock(ManagedAssetsService, {
			verifyManagedAssetOwnership: (ownerUserId, locators) =>
				Effect.succeed(
					locators.map((locator) => ({
						ownerUserId,
						retiredAt: null,
						key: locator.key,
						provider: locator.type,
						createdAt: new Date(0),
						contentType: "image/png",
						sha256: capturedAssetHash,
						size: capturedAssetBytes.byteLength,
					})),
				),
		}),
	),
);

const sourceUser = UserId.make("owner");
const destinationUser = UserId.make("recipient");
const createdAt = new Date("2026-10-01T00:00:00.000Z");

const beginRun = Effect.fn(function* (kind: "export" | "restore", userId: UserId) {
	const session = yield* DatabaseSession;
	const staging = yield* BackupStaging;
	const runId = BackupRunId.make(yield* randomUuid);
	yield* session.run((db) =>
		db.insert(tables.backupRun).values({ kind, userId, id: runId, status: "running" }),
	);
	yield* Effect.addFinalizer(() =>
		Effect.ensuring(
			staging.cleanup(runId).pipe(Effect.orDie),
			session
				.run((db) => db.delete(tables.backupRun).where(eq(tables.backupRun.id, runId)))
				.pipe(Effect.asVoid, Effect.orDie),
		),
	);
	yield* staging.begin(runId);
	return runId;
});

const subject = table("entity", "subject");
const capturedDocument = {
	...document({ items: rows(subject, { fields: [field("id", column(subject, "id"))] }) }),
	parameters: {
		fields: {
			text: { label: "Text", type: "string" as const, description: "Opaque text" },
			visitor: {
				label: "Visitor",
				type: "string" as const,
				description: "Visitor input",
				validation: { required: true as const },
			},
			source: {
				label: "Source",
				type: "string" as const,
				description: "Collection source",
				reference: { kind: "entity-source" as const },
			},
		},
	},
};
const javascriptFile = (path: string, source: string) =>
	clientArtifactFile({
		path,
		bytes: new TextEncoder().encode(source),
		contentType: "text/javascript; charset=utf-8",
	});

layer(services)((test) => {
	test.effect(
		"round-trips frozen code and results independently of current code, without links",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const definitions = yield* DefinitionRepository;
				const artifacts = yield* ClientArtifactsRepository;
				yield* session.transaction(definitions.replaceKernelDefinitions(kernelDefinitionSource()));
				const source = encodeEntitySourceReference({
					kind: "collection",
					collectionId: EntityId.make("deleted-source"),
				});
				const runtimeFile = javascriptFile("bootstrap.js", "export {}; // captured runtime");
				const runtimeArtifact = {
					...clientRuntimeArtifactMetadata(CLIENT_RUNTIME_ARTIFACT_NAME, [runtimeFile]),
					files: [runtimeFile],
				};
				const rendererFile = javascriptFile("module.js", 'export default () => "captured";');
				const rendererArtifact = {
					...clientRuntimeArtifactMetadata(kernelPublicationRenderer.name, [rendererFile]),
					files: [rendererFile],
				};
				const dependencyFile = clientArtifactFile({
					path: "module.js",
					contentType: "text/javascript; charset=utf-8",
					bytes: new TextEncoder().encode('export const main = () => "old dependency";'),
				});
				const dependencyArtifact = {
					...clientArtifactMetadata(PluginPackageId.make("test/dependency"), [dependencyFile], {
						imports: [],
						clientDeclarationHash: "d".repeat(64),
					}),
					files: [dependencyFile],
				};
				const currentDependencyFile = clientArtifactFile({
					path: "module.js",
					contentType: "text/javascript; charset=utf-8",
					bytes: new TextEncoder().encode('export const replacement = () => "current dependency";'),
				});
				const currentDependencyArtifact = {
					...clientArtifactMetadata(dependencyArtifact.packageId, [currentDependencyFile], {
						imports: [],
						clientDeclarationHash: "e".repeat(64),
					}),
					files: [currentDependencyFile],
				};

				const capturedComposition = yield* publicationComposition(
					runtimeArtifact.hash,
					rendererArtifact.hash,
				);
				const deletedCustomSource = encodeEntitySourceReference({
					kind: "saved-view",
					reference: { kind: "custom", savedViewId: SavedViewId.make("deleted-view") },
				});
				const snapshot: PublicationSnapshot = {
					document: capturedDocument,
					settings: { title: "Frozen" },
					arguments: { source, visitor: "captured", text: "source-page" },
					result: {
						data: {
							items: {
								type: "rows",
								pageInfo: { limit: 20, hasMore: true, nextCursor: "captured-cursor" },
								items: [
									{
										id: "deleted-source",
										literal: "source-page",
										asset: { type: "local", key: "captured-source-asset" },
									},
								],
							},
						},
					},
					composition: {
						...capturedComposition,
						identity: {
							...capturedComposition.identity,
							contributors: [
								...capturedComposition.identity.contributors,
								{
									kind: "plugin",
									scope: "system",
									pluginDependencies: {},
									revisionId: "old-revision",
									contentHash: "old-content",
									packageId: dependencyArtifact.packageId,
									pluginId: PluginId.make("old-dependency"),
									clientArtifactHash: dependencyArtifact.hash,
									exports: [
										{
											name: "main",
											kind: "presentation",
											entry: "client/main.tsx",
											automaticEntityPresentations: false,
										},
									],
								},
							],
						},
					},
				};
				yield* session.transaction(
					Effect.gen(function* () {
						yield* artifacts.persistClientArtifact(rendererArtifact);
						yield* artifacts.persistClientArtifact(runtimeArtifact);
						yield* artifacts.persistClientArtifact(dependencyArtifact);
						yield* artifacts.persistClientArtifact(currentDependencyArtifact);
						yield* session.run((db) =>
							db.insert(tables.publication).values([
								{
									snapshot,
									icon: "share",
									title: "Frozen",
									userId: sourceUser,
									showOwnerName: false,
									id: PublicationId.make("frozen"),
									definition: {
										mode: "snapshot",
										visitorParameters: [],
										arguments: { source, visitor: "captured" },
										page: { kind: "kernel", name: "publication" },
									},
								},
								{
									icon: "share",
									userId: sourceUser,
									showOwnerName: false,
									title: "Frozen custom source",
									snapshot: {
										...snapshot,
										arguments: { ...snapshot.arguments, source: deletedCustomSource },
									},
									definition: {
										mode: "snapshot",
										visitorParameters: [],
										page: { kind: "kernel", name: "publication" },
										arguments: { visitor: "captured", source: deletedCustomSource },
									},
								},
								...[
									{ source, label: "Deleted collection" },
									{ source: deletedCustomSource, label: "Deleted custom view" },
								].map(({ label, source: liveSource }) => ({
									title: label,
									icon: "share",
									userId: sourceUser,
									showOwnerName: false,
									definition: {
										mode: "live" as const,
										visitorParameters: [],
										arguments: { source: liveSource },
										page: { kind: "kernel" as const, name: "publication" as const },
									},
								})),
								{
									icon: "share",
									title: "Revoked",
									userId: sourceUser,
									showOwnerName: false,
									revokedAt: createdAt,
									id: PublicationId.make("revoked"),
									definition: {
										mode: "live",
										arguments: {},
										visitorParameters: [],
										page: { kind: "kernel", name: "publication" },
									},
								},
							]),
						);
						yield* session.run((db) =>
							db
								.insert(tables.publicationLink)
								.values({
									label: "Private link",
									tokenHash: "unexported-secret-hash",
									publicationId: PublicationId.make("frozen"),
								}),
						);
					}),
				);
				const fs = yield* FileSystem.FileSystem;
				const directory = yield* fs.makeTempDirectoryScoped({ prefix: "ryot-publication-backup-" });
				const exportRun = yield* beginRun("export", sourceUser);
				const exported = yield* session.transaction(
					(yield* BackupExportSnapshot).prepareExportSnapshot(
						sourceUser,
						`${directory}/events.ndjson`,
						exportRun,
					),
				);
				const records = yield* collectExportFixtureRecords(exported, fs);
				expect(records.publications.map(({ title }) => title).sort()).toEqual([
					"Frozen",
					"Frozen custom source",
				]);
				expect(exported.blobs).toHaveLength(3);
				expect(exported.blobs.map(({ sha256 }) => sha256)).toContain(
					sha256Hex(dependencyFile.contents),
				);
				expect(exported.blobs.map(({ sha256 }) => sha256)).not.toContain(
					sha256Hex(currentDependencyFile.contents),
				);
				expect(
					records.publications
						.find(({ title }) => title === "Frozen")
						?.snapshot?.composition.artifacts.map(({ hash }) => hash),
				).toContain(dependencyArtifact.hash);
				expect(exported.managedAssets.map(({ key }) => key)).toEqual(["captured-source-asset"]);
				expect(
					records.publications.find(({ title }) => title === "Frozen")?.snapshot?.result,
				).toMatchObject({
					data: { items: { items: [{ asset: { type: "local", key: capturedAssetHash } }] } },
				});
				expect(stableStringify(records.publications)).not.toContain("unexported-secret-hash");
				const archive = yield* validateArchiveStream(
					createArchiveStream({
						appVersion: "test",
						archiveId: exportRun,
						records: exported.records,
						redactions: exported.redactions,
						createdAt: createdAt.toISOString(),
						requiredPlugins: exported.requiredPlugins,
						blobs: exported.blobs.map(({ filePath, ...metadata }) => ({
							metadata,
							chunks: Stream.toAsyncIterable(fs.stream(filePath)),
						})),
						sections: exported.sections.map(({ filePath, ...section }) =>
							Object.assign(section, { chunks: Stream.toAsyncIterable(fs.stream(filePath)) }),
						),
						assets: [
							{
								chunks: [capturedAssetBytes],
								metadata: {
									contentType: "image/png",
									sha256: capturedAssetHash,
									path: `assets/${capturedAssetHash}`,
									size: capturedAssetBytes.byteLength,
								},
							},
						],
					}),
					{ directory },
				);
				const writer = yield* BackupRestoreWriter;
				const restoreRun = yield* beginRun("restore", destinationUser);
				const destinationDefinitions = yield* definitions.getUserSnapshot(destinationUser, {
					listed: true,
				});
				const blobs = new Map(archive.blobs.map((blob) => [blob.sha256, blob]));
				yield* writer.stageArchive(
					restoreRun,
					archive.records,
					archive.sections,
					new Map(),
					destinationDefinitions,
				);
				const withoutCapturedArtifact = new Map(blobs);
				for (const file of rendererArtifact.files) {
					withoutCapturedArtifact.delete(sha256Hex(file.contents));
				}
				const missingCapture = yield* Effect.result(
					writer.preflightArchive(
						restoreRun,
						archive.records,
						new Map(),
						destinationDefinitions,
						[],
						withoutCapturedArtifact,
					),
				);
				expect(Result.isFailure(missingCapture)).toBe(true);
				yield* writer.preflightArchive(
					restoreRun,
					archive.records,
					new Map(),
					destinationDefinitions,
					[],
					blobs,
				);
				yield* session.run((db) =>
					db
						.delete(tables.clientArtifactFile)
						.where(eq(tables.clientArtifactFile.artifactHash, dependencyArtifact.hash)),
				);
				yield* session.run((db) =>
					db
						.delete(tables.clientArtifact)
						.where(eq(tables.clientArtifact.hash, dependencyArtifact.hash)),
				);
				yield* session.transaction(
					writer.restoreArchive(
						destinationUser,
						restoreRun,
						archive.records,
						new Map(),
						destinationDefinitions,
						new Map([
							[`local:${capturedAssetHash}`, { type: "s3", key: "restored-captured-asset" }],
						]),
						blobs,
					),
				);
				const restored = yield* session.run((db) =>
					db
						.select()
						.from(tables.publication)
						.where(eq(tables.publication.userId, destinationUser)),
				);
				const frozen = restored.find(({ title }) => title === "Frozen");
				assert(frozen?.snapshot);
				expect(frozen.definition.page).toEqual({ kind: "kernel", name: "publication" });
				expect(frozen.snapshot.composition.identity).toEqual(snapshot.composition.identity);
				expect(frozen.snapshot.result).toEqual({
					data: {
						items: {
							type: "rows",
							pageInfo: { limit: 20, hasMore: true, nextCursor: "captured-cursor" },
							items: [
								{
									id: "deleted-source",
									literal: "source-page",
									asset: { type: "s3", key: "restored-captured-asset" },
								},
							],
						},
					},
				});
				expect(frozen.snapshot.arguments).toEqual(snapshot.arguments);
				expect(frozen.snapshot.settings).toEqual(snapshot.settings);
				expect(
					restored.find(({ title }) => title === "Frozen custom source")?.snapshot?.arguments[
						"source"
					],
				).toBe(deletedCustomSource);
				expect(frozen.revision).toBe(1);
				expect(yield* artifacts.loadClientArtifact(rendererArtifact.hash)).toEqual(
					rendererArtifact,
				);
				expect(yield* artifacts.loadClientArtifact(dependencyArtifact.hash)).toEqual(
					dependencyArtifact,
				);
				expect(
					frozen.snapshot.composition.identity.contributors.find(
						(contributor) => contributor.kind === "plugin",
					),
				).toMatchObject({
					revisionId: "old-revision",
					clientArtifactHash: dependencyArtifact.hash,
				});
				expect(
					yield* session.run((db) =>
						db
							.select()
							.from(tables.publicationLink)
							.where(eq(tables.publicationLink.publicationId, frozen.id)),
					),
				).toEqual([]);
			}),
		testTimeout,
	);
});
