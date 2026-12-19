import { ManagedAssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import { BackupRunId, EntitySchemaSlug, UserId } from "@ryot-io/contract/schema/brands";
import { managedAssetItemSchema } from "@ryot-io/contract/schema/core";
import { backupRunRecipe, backupRunsRecipe } from "@ryot-io/ryotql-recipes/backups";
import { anyOf } from "@ryot-io/testing/matchers";
import { randomUuid } from "@ryot-io/testing/random";
import { webRequest } from "@ryot-io/testing/web-request";
import { Effect, Option, Schema } from "effect";

import {
	collectRyotQLRecipeItems,
	createAuthenticatedClient,
	createEntity,
	createPluginScope,
	deleteUserAndWait,
	downloadBackupArchive,
	executeRyotQLRecipe,
	exportAndDownloadBackup,
	findEntityIdByName,
	getEntity,
	installTestPluginBundle,
	literalSandboxSource,
	pollBackupRunUntilTerminal,
	restoreBackup,
	startBackupExport,
	uninstallTestPlugin,
	uploadPermanentAsset,
} from "~/fixtures/kernel";
import { manifestText } from "~/fixtures/kernel/manifest-text";
import { assertTaggedError } from "~/support/assertions";
import { assert, describe, expect, it } from "~/support/effect-test";
import { getApiUrl } from "~/support/harness-target";

describe("backup lifecycle", () => {
	it.live("deletes only the freshly signed-in account and invalidates its token", () =>
		Effect.gen(function* () {
			const owner = yield* createAuthenticatedClient();
			const other = yield* createAuthenticatedClient();
			const runId = yield* startBackupExport(other.client);
			const request = (confirm: boolean) =>
				owner.client.call((c) => c.account.selfDeletion({ payload: { confirm } }));
			expect(yield* request(false)).toEqual({ state: "ready" });
			expect(yield* request(true)).toEqual({ state: "accepted" });
			assertTaggedError(yield* Effect.flip(request(false)), "AuthUnauthorized");
			expect((yield* pollBackupRunUntilTerminal(other.client, runId)).status).toBe("completed");
		}),
	);

	it.live("exports, isolates, downloads, and deletes a completed backup", () =>
		Effect.gen(function* () {
			const owner = yield* createAuthenticatedClient();
			const other = yield* createAuthenticatedClient();
			const runId = yield* startBackupExport(owner.client);
			const completed = yield* pollBackupRunUntilTerminal(owner.client, runId);
			if (completed.status !== "completed") {
				throw new Error(
					`Backup export '${runId}' failed with ${completed.failure?.code ?? "unknown"}`,
				);
			}

			const fetched = yield* executeRyotQLRecipe(owner.client, backupRunRecipe, { id: runId });
			const listed = yield* collectRyotQLRecipeItems(owner.client, backupRunsRecipe, {}, "runs");

			expect(Option.getOrUndefined(fetched)).toEqual(completed);
			expect(listed.find(({ id }) => id === runId)).toEqual(completed);
			expect(completed).toMatchObject({ id: runId, failure: null, progress: 100, kind: "export" });
			expect(["local", "s3"]).toContain<unknown>(completed.artifactProvider);
			for (const timestamp of [
				completed.createdAt,
				completed.expiresAt,
				completed.startedAt,
				completed.finishedAt,
			]) {
				expect(timestamp).toEqual<unknown>(anyOf(String));
				expect(Number.isNaN(Date.parse(timestamp ?? ""))).toBe(false);
			}

			const download = yield* downloadBackupArchive(owner.client, runId);
			expect(download.bytes.byteLength).toBeGreaterThan(0);
			expect(download.bytes.slice(0, 2)).toEqual(new Uint8Array([0x50, 0x4b]));
			expect(download.headers.get("content-disposition")).toMatch(
				/^attachment; filename="ryot-backup-.+\.zip"; filename\*=UTF-8''ryot-backup-.+\.zip$/,
			);

			expect(
				Option.isNone(yield* executeRyotQLRecipe(other.client, backupRunRecipe, { id: runId })),
			).toBe(true);
			const deleteError = yield* Effect.flip(
				other.client.call((c) => c.backups.deleteRun({ params: { id: BackupRunId.make(runId) } })),
			);
			assertTaggedError(deleteError, "BackupNotFound");
			expect(deleteError.reason).toEqual({ code: "run-not-found" });

			const foreignTicket = yield* Effect.flip(
				other.client.call((c) =>
					c.backups.createDownloadTicket({ params: { id: BackupRunId.make(runId) } }),
				),
			);
			assertTaggedError(foreignTicket, "BackupNotFound");
			const invalidTicket = yield* webRequest(
				`${getApiUrl()}/backups/runs/${runId}/download?ticket=invalid`,
			);
			expect(invalidTicket.status).toBe(404);

			expect(
				yield* owner.client.call((c) =>
					c.backups.deleteRun({ params: { id: BackupRunId.make(runId) } }),
				),
			).toEqual({ id: runId });
			expect(
				Option.isNone(yield* executeRyotQLRecipe(owner.client, backupRunRecipe, { id: runId })),
			).toBe(true);
			expect(
				(yield* collectRyotQLRecipeItems(owner.client, backupRunsRecipe, {}, "runs")).some(
					({ id }) => id === runId,
				),
			).toBe(false);
		}),
	);

	it.live("round-trips a schema-declared managed asset into a clean account", () =>
		Effect.gen(function* () {
			const pluginSlug = createPluginScope(`backup-assets-${yield* randomUuid}`);
			const schemaSlug = `backup-asset-${yield* randomUuid}`;
			const scriptSlug = `${pluginSlug}.fixture`;
			const entry = "backend/scripts/fixture.sandbox.ts";
			const propertiesSchema = {
				fields: {
					title: { description: "Title", type: "string" as const, label: manifestText("Title") },
					attachment: {
						...managedAssetItemSchema,
						label: manifestText("Attachment"),
						description: "Managed attachment",
					},
				},
			};
			const installedPlugin = yield* Effect.acquireRelease(
				installTestPluginBundle({
					pluginSlug,
					scope: "system",
					files: {
						[entry]: literalSandboxSource({
							value: true,
							slug: scriptSlug,
							name: "Backup asset fixture",
						}),
					},
					entitySchemas: [
						{
							icon: "book",
							slug: schemaSlug,
							eventSchemas: [],
							propertiesSchema,
							name: manifestText("Backup Asset Fixture"),
						},
					],
					scripts: [
						{
							entry,
							slug: scriptSlug,
							capabilities: [],
							kind: "operation",
							name: "Backup asset fixture",
							requiredPluginConfigKeys: [],
						},
					],
				}),
				uninstallTestPlugin,
			);
			const schemaId = EntitySchemaSlug.make(schemaSlug);
			const source = yield* createAuthenticatedClient();
			const other = yield* createAuthenticatedClient();
			const assetBytes = new TextEncoder().encode(
				`backup managed asset ${yield* randomUuid}\nsecond line\n`,
			);
			const sourceLocator = yield* uploadPermanentAsset(source.client, {
				body: assetBytes,
				contentType: "text/csv",
				fileName: "backup-asset.csv",
			});

			const title = `Backup asset entity ${yield* randomUuid}`;
			const sourceEntity = yield* createEntity(source.client, {
				name: title,
				properties: { title, attachment: sourceLocator },
				entitySchema: { slug: schemaId, owner: definitionOwner(installedPlugin.pluginId) },
			});
			expect((yield* getEntity(source.client, sourceEntity.id)).properties).toEqual({
				title,
				attachment: sourceLocator,
			});

			const sourceOwnershipError = yield* Effect.flip(
				other.client.call((c) =>
					c.uploads.resolveDownloads({ payload: { assets: [sourceLocator] } }),
				),
			);
			assertTaggedError(sourceOwnershipError, "UploadBadRequest");

			const { bytes: archive } = yield* exportAndDownloadBackup(source.client);
			const proof = yield* source.client.call((c) => c.account.deletionProof());
			assert(proof, "Expected a deletion proof");
			const check = (userId: typeof source.userId) =>
				other.client.call((c) =>
					c.accountDeletion.check({ payload: { proof, userId: UserId.make(userId) } }),
				);
			expect(yield* check(source.userId)).toBe(false);
			const deletion = yield* deleteUserAndWait(source.userId);
			expect(yield* check(source.userId)).toBe(true);
			expect(yield* check(other.userId)).toBe(false);
			const params = { operationId: deletion.id };
			assertTaggedError(
				yield* Effect.flip(other.client.call((c) => c.instanceAdmin.deletionStatus({ params }))),
				"AuthUnauthorized",
			);
			expect(
				yield* other.client.adminCall((c) => c.instanceAdmin.deletionStatus({ params })),
			).toEqual({ status: "completed" });
			expect(
				yield* other.client.adminCall((c) =>
					c.instanceAdmin.deleteUser({ params: { userId: deletion.userId } }),
				),
			).toEqual(params);

			const target = yield* createAuthenticatedClient();
			const restore = yield* restoreBackup(target.client, archive);
			if (restore.run.status !== "completed") {
				throw new Error(
					`Backup restore '${restore.id}' failed with ${restore.run.failure?.code ?? "unknown"}`,
				);
			}
			const restoredEntity = yield* getEntity(
				target.client,
				yield* findEntityIdByName(target.client, {
					name: title,
					entitySchema: { slug: schemaId, owner: definitionOwner(installedPlugin.pluginId) },
				}),
			);
			const targetLocator = yield* Schema.decodeUnknownEffect(ManagedAssetLocator)(
				restoredEntity.properties.attachment,
			);

			expect(restoredEntity.name).toBe(sourceEntity.name);
			expect(restoredEntity.entitySchemaSlug).toBe(schemaId);
			expect(restoredEntity.properties).toEqual({ title, attachment: targetLocator });
			expect(targetLocator.type).toBe("s3");
			expect(targetLocator.key).not.toBe(sourceLocator.key);

			const targetOwnershipError = yield* Effect.flip(
				other.client.call((c) =>
					c.uploads.resolveDownloads({ payload: { assets: [targetLocator] } }),
				),
			);
			assertTaggedError(targetOwnershipError, "UploadBadRequest");
			const resolved = yield* target.client.call((c) =>
				c.uploads.resolveDownloads({ payload: { assets: [targetLocator] } }),
			);
			expect(resolved).toHaveLength(1);
			expect(resolved[0]?.asset).toEqual(targetLocator);
			expect(resolved[0]?.expiresAt).toEqual<unknown>(anyOf(String));
			expect(Number.isNaN(Date.parse(resolved[0]?.expiresAt ?? ""))).toBe(false);
			const targetDownload = yield* webRequest(
				new URL(resolved[0]?.downloadUrl ?? "", `${getApiUrl()}/`),
			);
			expect(targetDownload.status).toBe(200);
			expect(new Uint8Array(yield* Effect.promise(() => targetDownload.arrayBuffer()))).toEqual(
				assetBytes,
			);
		}),
	);
});
