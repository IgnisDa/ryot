import { dataJsonSourceReference } from "@ryot-io/contract/modules/imports/data-json";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import { encodeEntitySourceReference } from "@ryot-io/contract/modules/ryotql/entity-source";
import {
	EntitySchemaSlug,
	EventSchemaSlug,
	PublicationId,
	RelationshipSchemaSlug,
} from "@ryot-io/contract/schema/brands";
import { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { mediaPlugin } from "@ryot-io/media-plugin";
import {
	type PluginUserSettingsPage,
	pluginUserSettingsRecipe,
} from "@ryot-io/ryotql-recipes/plugin-user-settings";
import {
	pluginWorkspaceFileRecipe,
	pluginWorkspacesRecipe,
} from "@ryot-io/ryotql-recipes/plugin-workspaces";
import { kernelPublicationVisitorParameters } from "@ryot-io/ryotql-recipes/publication-browse";
import { anyOf, objectContaining } from "@ryot-io/testing/matchers";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect, Schema } from "effect";
import { unzipSync, zipSync } from "fflate";

import {
	type Client,
	cloneSavedView,
	collectRyotQLRecipeItems,
	createAuthenticatedClient,
	createCollection,
	createEntity,
	createIntegration,
	createPluginSavedView,
	createPluginScope,
	createRelationship,
	deleteUserAndWait,
	enqueueProviderEntityImport,
	exportAndDownloadBackup,
	fakeProviderDetailsResult,
	findBuiltinSavedView,
	findEntityIdByName,
	findPluginInstallationByPackage,
	findRelationshipBySchema,
	findSavedViewById,
	getEntity,
	getEntitySchema,
	getGlobalEntityByProvenance,
	getNotificationSubscription,
	getSavedView,
	getUserSettings,
	installFixtureClientPlugin,
	installPrivatePluginPackage,
	installTestPluginBundle,
	listEventSchemas,
	listEventsForEntity,
	listImportedEntityNames,
	listIntegrations,
	listNotificationSubscriptions,
	listRelationshipSchemas,
	listSavedViews,
	literalSandboxSource,
	pollImportRunUntilTerminal,
	pollProviderEntityImportResult,
	providerSandboxScript,
	providerSandboxSource,
	restoreBackup,
	seedEntity,
	sendDataWebhook,
	setNotificationRuleActive,
	setPluginHomeView,
	settledPrivateInstallation,
	testPluginEntitySchema,
	testPluginManifest,
	uninstallTestPlugin,
	updatePluginState,
	updateUserSettingsPreferences,
} from "~/fixtures/kernel";
import { installBackupReferencePlugin, readBackupSection } from "~/fixtures/kernel/backups";
import { compilePluginPackage } from "~/fixtures/kernel/compiled-package";
import { manifestText } from "~/fixtures/kernel/manifest-text";
import { pollUntil } from "~/fixtures/kernel/polling";
import { activateReadingLogPlugin, visitorAddressHeaders } from "~/fixtures/kernel/publications";
import { executeRyotQLRecipe } from "~/fixtures/kernel/ryotql";
import {
	assertCompleted,
	assertPresent,
	assertTaggedError,
	requirePresent,
} from "~/support/assertions";
import { assert, describe, expect, it } from "~/support/effect-test";
import { getSharedHarnessTarget } from "~/support/harness-target";

type PluginUserSettingsRecord = PluginUserSettingsPage["items"][number];

const getPluginUserSettings = (client: Client) =>
	collectRyotQLRecipeItems(client, pluginUserSettingsRecipe, {}, "installations");

const requireSettingsForField = (
	settings: ReadonlyArray<PluginUserSettingsRecord>,
	fieldName: string,
) =>
	requirePresent(
		settings.find(({ settingsSchema }) => Object.hasOwn(settingsSchema.fields, fieldName)),
		`Missing plugin user settings field '${fieldName}'`,
	);

describe("backup export and restore round trip", () => {
	for (const mode of ["live", "snapshot"] as const) {
		it.live(`restores ${mode} publications without sharing their links`, () =>
			Effect.gen(function* () {
				const source = yield* createAuthenticatedClient();
				const target = yield* createAuthenticatedClient();
				const collection = yield* createCollection(source.client, { name: "Published collection" });
				const argumentsValue = {
					source: encodeEntitySourceReference({ kind: "collection", collectionId: collection.id }),
				};
				const original = yield* source.client.call((c) =>
					c.publications.create({
						payload: {
							mode,
							icon: "book",
							showOwnerName: false,
							arguments: argumentsValue,
							title: "Portable publication",
							description: "Retained presentation",
							page: { kind: "kernel", name: "publication" },
							visitorParameters: kernelPublicationVisitorParameters(mode),
						},
					}),
				);
				const link = yield* source.client.call((c) =>
					c.publications.createLink({
						payload: {
							expiresAt: null,
							label: "Excluded link",
							publicationId: original.publicationId,
						},
					}),
				);
				const backup = yield* exportAndDownloadBackup(source.client);
				const before = yield* readBackupSection(backup.bytes, "publications.ndjson");
				expect(before).toHaveLength(1);
				const restored = yield* restoreBackup(target.client, backup.bytes);
				assertCompleted(restored.run, "publication restore");
				const exported = yield* exportAndDownloadBackup(target.client);
				const after = yield* readBackupSection(exported.bytes, "publications.ndjson");
				expect(after).toHaveLength(1);
				const row = requirePresent(after[0], "Restored publication missing");
				expect(row["id"]).not.toBe(original.publicationId);
				const publicationId = yield* Schema.decodeUnknownEffect(PublicationId)(row["id"]);
				const rejectedLink = yield* Effect.flip(
					target.client.call(
						(c) =>
							c.publicationVisits.exchange({ payload: { publicationId, secret: link.secret } }),
						visitorAddressHeaders(),
					),
				);
				assertTaggedError(rejectedLink, "PublicationUnavailable");
				const preview = yield* target.client.call((c) =>
					c.publications.preview({ payload: { publicationId } }),
				);
				expect(preview.sessionToken.length).toBeGreaterThan(0);
				expect(row["definition"]).toMatchObject({
					mode,
					page: { kind: "kernel", name: "publication" },
				});
				const restoredCollectionId = yield* findEntityIdByName(target.client, {
					name: collection.name,
					entitySchema: { owner: { kind: "kernel" }, slug: EntitySchemaSlug.make("collection") },
				});
				expect(restoredCollectionId).not.toBe(collection.id);
				expect(row["definition"]).toMatchObject({
					arguments: {
						source: encodeEntitySourceReference({
							kind: "collection",
							collectionId: restoredCollectionId,
						}),
					},
				});
				if (mode === "snapshot") {
					const snapshot = yield* Schema.decodeUnknownEffect(
						Schema.Record(Schema.String, Schema.Json),
					)(row["snapshot"]);
					const originalSnapshot = yield* Schema.decodeUnknownEffect(
						Schema.Record(Schema.String, Schema.Json),
					)(before[0]?.["snapshot"]);
					expect(snapshot["result"]).toEqual(originalSnapshot["result"]);
					expect(snapshot["arguments"]).toEqual({
						source: encodeEntitySourceReference({
							kind: "collection",
							collectionId: restoredCollectionId,
						}),
					});
				} else {
					expect(row["snapshot"]).toBeNull();
				}
				const serialized = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(after);
				expect(serialized).not.toContain(link.secret);
				expect(serialized).not.toContain(link.linkId);
			}),
		);
	}

	it.live("restores plugin drafts, including one never switched on, and builds them", () =>
		Effect.gen(function* () {
			const source = yield* createAuthenticatedClient();
			const target = yield* createAuthenticatedClient();
			const readingLog = yield* activateReadingLogPlugin(source.client);
			yield* readingLog.tools.build("plugin_edit", {
				pluginId: readingLog.pluginId,
				expectedDraftRevision: readingLog.draftRevision,
				edits: [
					{
						path: "shared/messages/en.json",
						oldText: "Keep a log of your items.",
						newText: "Keep a log of your reading.",
					},
				],
			});
			const wishlist = yield* readingLog.tools.build("plugin_create", {
				name: "Wishlist",
				slug: "wishlist",
				template: "blank",
			});

			const backup = yield* exportAndDownloadBackup(source.client);
			const records = yield* readBackupSection(backup.bytes, "plugin-workspaces.ndjson");
			expect(records.map((record) => Array.isArray(record["files"]))).toEqual([true, true]);
			const restored = yield* restoreBackup(target.client, backup.bytes);
			assertCompleted(restored.run, "plugin workspace restore");

			const workspaces = yield* pollUntil(
				"the restored drafts' builds",
				executeRyotQLRecipe(target.client, pluginWorkspacesRecipe, {}).pipe(
					Effect.map(({ items }) =>
						items.length === 2 && items.every(({ build }) => build.status === "built")
							? items
							: null,
					),
				),
			);
			expect(workspaces.map(({ draftRevision }) => draftRevision)).toEqual([1, 1]);
			const restoredLog = requirePresent(
				workspaces.find(({ isActivated }) => isActivated),
				"Restored reading log workspace missing",
			);
			const restoredWishlist = requirePresent(
				workspaces.find(({ isActivated }) => !isActivated),
				"Restored wishlist draft missing",
			);
			expect(restoredLog.pluginId).not.toBe(readingLog.pluginId);
			expect(restoredWishlist.pluginId).not.toBe(wishlist.pluginId);
			const messages = yield* executeRyotQLRecipe(target.client, pluginWorkspaceFileRecipe, {
				pluginId: restoredLog.pluginId,
				path: "shared/messages/en.json",
			});
			expect(messages?.text).toContain("Keep a log of your reading.");
		}),
	);

	it.live(
		"restores a missing compact provider reference without provider access or historical recapture",
		() =>
			Effect.gen(function* () {
				const fixture = yield* installBackupReferencePlugin({ providerUnavailable: true });
				const source = yield* createAuthenticatedClient();
				const target = yield* createAuthenticatedClient();
				const schema = yield* getEntitySchema(source.client, fixture.entitySchema);
				const providerId = requirePresent(
					schema.providers.find(({ providerSlug }) => providerSlug === fixture.providerSlug)
						?.providerId,
					"Expected reference provider",
				);
				const originalExternalId = `original-${yield* randomUuid}`;
				const restoredExternalId = `missing-${yield* randomUuid}`;
				const shared = yield* seedEntity({
					providerId,
					target: source.client.target,
					properties: { quantity: 999 },
					externalId: originalExternalId,
					entitySchema: fixture.entitySchema,
					name: "Unavailable shared reference",
				});
				const owned = yield* createEntity(source.client, {
					properties: { quantity: 80 },
					entitySchema: fixture.entitySchema,
					name: "Retained historical subject",
				});
				const properties = {
					snapshot: {
						count: 1,
						quantity: 12.5,
						groups: [{ quantity: 12.5, entityIds: [shared.id] }],
					},
				};
				const created = yield* source.client.call((c) =>
					c.events.create({
						payload: [
							{
								properties,
								entityId: owned.id,
								occurredAt: "2026-02-03T04:05:06.000Z",
								eventSchemaSlug: fixture.eventSchemaSlug,
							},
						],
					}),
				);
				expect(created.failure).toBeNull();
				const backup = yield* exportAndDownloadBackup(source.client);
				const dependencies = yield* readBackupSection(backup.bytes, "entity-dependencies.ndjson");
				const reference = requirePresent(
					dependencies.find((row) => row["id"] === shared.id),
					"Expected compact reference",
				);
				expect(reference["kind"]).toBe("provider-reference");
				expect(reference["properties"]).toBeUndefined();
				expect(reference["translations"]).toBeUndefined();
				const entries = unzipSync(backup.bytes);
				const encodedDependencies = yield* Effect.forEach(dependencies, (row) =>
					Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(
						row === reference ? Object.assign({}, row, { externalId: restoredExternalId }) : row,
					),
				);
				const changedDependencies = new TextEncoder().encode(`${encodedDependencies.join("\n")}\n`);
				const manifest = yield* Schema.decodeEffect(
					Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
				)(new TextDecoder().decode(requirePresent(entries["manifest.json"], "Expected manifest")));
				const sections = yield* Schema.decodeUnknownEffect(
					Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
				)(manifest["sections"]);
				const sha256 = new Bun.CryptoHasher("sha256").update(changedDependencies).digest("hex");
				const changedManifest = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
					...manifest,
					sections: sections.map((section) =>
						section["path"] === "entity-dependencies.ndjson"
							? Object.assign({}, section, { sha256 })
							: section,
					),
				});
				const restored = yield* restoreBackup(
					target.client,
					zipSync({
						...entries,
						"entity-dependencies.ndjson": changedDependencies,
						"manifest.json": new TextEncoder().encode(changedManifest),
					}),
				);
				assertCompleted(restored.run, "offline compact reference restore");
				const dependency = yield* getGlobalEntityByProvenance(target.client, {
					providerId,
					externalId: restoredExternalId,
					entitySchemaSlug: fixture.entitySchema.slug,
				});
				expect(dependency.id).not.toBe(shared.id);
				const placeholder = yield* getEntity(target.client, dependency.id);
				expect(placeholder.name).toBe(shared.name);
				expect(placeholder.properties).toEqual({});
				expect(placeholder.populatedAt).toBeNull();
				const subjectId = yield* findEntityIdByName(target.client, {
					name: owned.name,
					entitySchema: fixture.entitySchema,
				});
				const events = yield* listEventsForEntity(target.client, subjectId, undefined, 100);
				expect(events).toHaveLength(1);
				expect(events[0]?.properties).toEqual({
					snapshot: {
						count: 1,
						quantity: 12.5,
						groups: [{ quantity: 12.5, entityIds: [dependency.id] }],
					},
				});
			}),
	);

	for (const includeGlobalDependency of [false, true]) {
		it.live(
			includeGlobalDependency
				? "retains frozen event snapshots with a global provider dependency reachable only through nested references"
				: "retains frozen event quantities and remaps nested entity reference arrays",
			() =>
				Effect.gen(function* () {
					const fixture = yield* installBackupReferencePlugin();
					const source = yield* createAuthenticatedClient();
					const target = yield* createAuthenticatedClient(
						getSharedHarnessTarget(),
						"America/New_York",
					);
					if (includeGlobalDependency) {
						yield* updateUserSettingsPreferences(source.client, {
							ratingScale: "three-point",
							reportingTimeZone: TimeZone.make("Asia/Kolkata"),
						});
					}
					const record = yield* createEntity(source.client, {
						name: "Backup record",
						properties: { quantity: 80 },
						entitySchema: fixture.entitySchema,
					});
					const reference = yield* createEntity(source.client, {
						name: "Backup reference",
						properties: { quantity: 60 },
						entitySchema: fixture.entitySchema,
					});
					const installedSchema = yield* getEntitySchema(source.client, fixture.entitySchema);
					const providerId = requirePresent(
						installedSchema.providers.find(
							({ providerSlug }) => providerSlug === fixture.providerSlug,
						)?.providerId,
						"Backup reference provider is missing",
					);
					const externalId = `snapshot-only-${yield* randomUuid}`;
					const globalReference = includeGlobalDependency
						? yield* seedEntity({
								providerId,
								externalId,
								properties: { quantity: 99 },
								target: source.client.target,
								name: "Shared backup reference",
								entitySchema: fixture.entitySchema,
							})
						: undefined;
					const occurredAt = "2026-02-03T04:05:06.000Z";
					const properties = {
						snapshot: {
							count: 3,
							quantity: 12.5,
							groups: [
								{ quantity: 4.25, entityIds: [reference.id, record.id, reference.id] },
								{ quantity: 0, entityIds: [] },
								{ quantity: 8.25, entityIds: globalReference ? [globalReference.id] : [record.id] },
							],
						},
					};
					const written = yield* source.client.call((c) =>
						c.events.create({
							payload: [
								{
									occurredAt,
									properties,
									entityId: record.id,
									eventSchemaSlug: fixture.eventSchemaSlug,
								},
							],
						}),
					);
					expect(written.failure).toBeNull();
					const outcome = written.outcomes[0];
					assert(outcome?.status === "written");
					const { bytes } = yield* exportAndDownloadBackup(source.client);
					if (globalReference) {
						expect(
							yield* readBackupSection(bytes, "entity-dependencies.ndjson"),
						).toContainEqual<unknown>(objectContaining({ id: globalReference.id }));
					}
					yield* deleteUserAndWait(source.userId);
					const restored = yield* restoreBackup(target.client, bytes);
					assertCompleted(restored.run, "retained event snapshot restore");
					const restoredPreferences = (yield* getUserSettings(target.client)).preferences;
					expect(restoredPreferences.reportingTimeZone).toBe(
						TimeZone.make(includeGlobalDependency ? "Asia/Kolkata" : "UTC"),
					);
					expect(restoredPreferences.ratingScale).toBe(
						includeGlobalDependency ? "three-point" : "hundred",
					);
					const restoredRecordId = yield* findEntityIdByName(target.client, {
						name: record.name,
						entitySchema: fixture.entitySchema,
					});
					const restoredReferenceId = yield* findEntityIdByName(target.client, {
						name: reference.name,
						entitySchema: fixture.entitySchema,
					});
					const restoredGlobalReference = globalReference
						? yield* getGlobalEntityByProvenance(target.client, {
								providerId,
								externalId,
								entitySchemaSlug: fixture.entitySchema.slug,
							})
						: undefined;
					expect(restoredRecordId).not.toBe(record.id);
					expect(restoredReferenceId).not.toBe(reference.id);
					expect((yield* getEntity(target.client, restoredRecordId)).properties).toEqual({
						quantity: 80,
					});
					expect((yield* getEntity(target.client, restoredReferenceId)).properties).toEqual({
						quantity: 60,
					});
					expect(
						yield* listEventsForEntity(target.client, restoredRecordId, undefined, 100),
					).toEqual<unknown>([
						{
							occurredAt,
							id: anyOf(String),
							sessionEntityId: undefined,
							eventSchemaSlug: fixture.eventSchemaSlug,
							properties: {
								snapshot: {
									count: 3,
									quantity: 12.5,
									groups: [
										{
											quantity: 4.25,
											entityIds: [restoredReferenceId, restoredRecordId, restoredReferenceId],
										},
										{ quantity: 0, entityIds: [] },
										{
											quantity: 8.25,
											entityIds: restoredGlobalReference
												? [restoredGlobalReference.id]
												: [restoredRecordId],
										},
									],
								},
							},
						},
					]);
					if (restoredGlobalReference) {
						expect(
							(yield* getEntity(target.client, restoredGlobalReference.id)).properties,
						).toEqual({ quantity: 99 });
					}
				}),
		);
	}

	it.live("maps plugin and saved-view identities while the source account still exists", () =>
		Effect.gen(function* () {
			const source = yield* createAuthenticatedClient();
			const target = yield* createAuthenticatedClient();
			const fixturePlugin = yield* installFixtureClientPlugin(source.client);
			const pluginId = fixturePlugin.pluginId;
			const mediaInstallation = yield* findPluginInstallationByPackage(source.client, {
				scope: "system",
				packageId: mediaPlugin.metadata.packageId,
			});
			const view = yield* createPluginSavedView(
				source.client,
				{ pluginId, kind: "plugin", exportName: "fixture-home" },
				{},
				{ name: "Coexisting backup view", workspaceInstallationId: fixturePlugin.installationId },
			);
			yield* setPluginHomeView(source.client, mediaInstallation.installationId, view.reference);

			const { bytes } = yield* exportAndDownloadBackup(source.client);
			const restored = yield* restoreBackup(target.client, bytes);
			assertCompleted(restored.run, "coexisting-account backup restore");

			const targetFixturePlugin = yield* findPluginInstallationByPackage(target.client, {
				scope: "user",
				packageId: fixturePlugin.packageId,
			});
			const restoredViewRecord = requirePresent(
				(yield* listSavedViews(target.client, {
					installationId: targetFixturePlugin.installationId,
				})).find(({ name }) => name === "Coexisting backup view"),
				"Restored fixture saved view was not found",
			);
			const restoredView = yield* getSavedView(target.client, restoredViewRecord.reference);
			expect(restoredView.id).not.toBe(view.id);
			assert(restoredView.renderer.kind === "plugin");
			expect(restoredView.renderer.pluginId).not.toBe(pluginId);
			expect(restoredView.renderer.exportName).toBe("fixture-home");
			const targetMediaInstallation = yield* findPluginInstallationByPackage(target.client, {
				scope: "system",
				packageId: mediaPlugin.metadata.packageId,
			});
			expect(targetMediaInstallation.homeSavedView).toEqual(restoredViewRecord.reference);

			expect((yield* getSavedView(source.client, view.reference)).id).toBe(view.id);
		}),
	);

	it.live("restores portable user state into a clean account exactly once", () =>
		Effect.gen(function* () {
			const suffix = yield* randomUuid;
			const pluginSlug = createPluginScope(`backup-round-trip-${suffix}`);
			const entitySchemaSlug = `backup-entity-${suffix}`;
			const eventSchemaSlug = `backup-event-${suffix}`;
			const relationshipSchemaSlug = `backup-relationship-${suffix}`;
			const pluginViewSlug = `backup-view-${suffix}`;
			const entityPropertiesSchema = {
				fields: {
					details: {
						type: "object" as const,
						label: manifestText("Details"),
						description: "Portable nested details",
						properties: {
							note: {
								type: "string" as const,
								label: manifestText("Note"),
								description: "Optional note",
							},
							tags: {
								type: "array" as const,
								label: manifestText("Tags"),
								description: "Ordered tags",
								items: { description: "Tag", type: "string" as const, label: manifestText("Tag") },
							},
							metrics: {
								type: "object" as const,
								description: "Nested metrics",
								label: manifestText("Metrics"),
								properties: {
									score: {
										description: "Score",
										type: "number" as const,
										label: manifestText("Score"),
									},
									checkpoints: {
										type: "array" as const,
										description: "Checkpoints",
										label: manifestText("Checkpoints"),
										items: {
											type: "integer" as const,
											description: "Checkpoint",
											label: manifestText("Checkpoint"),
										},
									},
								},
							},
						},
					},
				},
			};
			const eventPropertiesSchema = {
				fields: {
					sequence: {
						type: "integer" as const,
						description: "Event sequence",
						label: manifestText("Sequence"),
					},
					labels: {
						type: "array" as const,
						description: "Event labels",
						label: manifestText("Labels"),
						items: { description: "Label", type: "string" as const, label: manifestText("Label") },
					},
					context: {
						type: "object" as const,
						description: "Event context",
						label: manifestText("Context"),
						properties: {
							note: {
								type: "string" as const,
								label: manifestText("Note"),
								description: "Context note",
							},
						},
					},
				},
			};
			const relationshipPropertiesSchema = {
				fields: {
					weight: {
						type: "integer" as const,
						label: manifestText("Weight"),
						description: "Relationship weight",
					},
					labels: {
						type: "array" as const,
						label: manifestText("Labels"),
						description: "Relationship labels",
						items: { description: "Label", type: "string" as const, label: manifestText("Label") },
					},
				},
			};
			const scriptSlug = `${pluginSlug}.fixture`;
			const entry = "backend/scripts/fixture.sandbox.ts";
			const systemPlugin = yield* Effect.acquireRelease(
				installTestPluginBundle({
					pluginSlug,
					scope: "system",
					scripts: [
						{
							entry,
							slug: scriptSlug,
							capabilities: [],
							kind: "operation",
							requiredPluginConfigKeys: [],
							name: "Backup round trip fixture",
						},
					],
					files: {
						"client/page.tsx": "export default function BackupPage() { return null; }",
						[entry]: literalSandboxSource({
							value: true,
							slug: scriptSlug,
							name: "Backup round trip fixture",
						}),
					},
					savedViews: [
						{
							sortOrder: 0,
							settings: {},
							dataSources: null,
							slug: pluginViewSlug,
							icon: "layout-dashboard",
							name: manifestText("Backup plugin page"),
							renderer: { kind: "plugin", exportName: "backup-page" },
						},
					],
					relationshipSchemas: [
						{
							slug: relationshipSchemaSlug,
							sourceEntitySchemaSlug: entitySchemaSlug,
							targetEntitySchemaSlug: entitySchemaSlug,
							propertiesSchema: relationshipPropertiesSchema,
							name: manifestText("Backup Round Trip Relationship"),
						},
					],
					clientDefinition: {
						routes: {},
						entities: {},
						homeView: pluginViewSlug,
						exports: {
							"backup-page": {
								kind: "page",
								entry: "client/page.tsx",
								settingsSchema: { fields: {} },
								automaticEntityPresentations: false,
							},
						},
					},
					entitySchemas: [
						{
							icon: "book",
							slug: entitySchemaSlug,
							propertiesSchema: entityPropertiesSchema,
							name: manifestText("Backup Round Trip Item"),
							eventSchemas: [
								{
									slug: eventSchemaSlug,
									propertiesSchema: eventPropertiesSchema,
									name: manifestText("Backup Round Trip Event"),
								},
							],
						},
					],
				}),
				uninstallTestPlugin,
			);
			const entitySchema = {
				schemaId: EntitySchemaSlug.make(entitySchemaSlug),
				reference: {
					slug: EntitySchemaSlug.make(entitySchemaSlug),
					owner: definitionOwner(systemPlugin.pluginId),
				},
			};
			const eventSchema = {
				propertiesSchema: eventPropertiesSchema,
				id: EventSchemaSlug.make(eventSchemaSlug),
			};
			const relationshipSchema = {
				propertiesSchema: relationshipPropertiesSchema,
				id: RelationshipSchemaSlug.make(relationshipSchemaSlug),
				reference: {
					owner: definitionOwner(systemPlugin.pluginId),
					slug: RelationshipSchemaSlug.make(relationshipSchemaSlug),
				},
			};
			const source = yield* createAuthenticatedClient();
			const target = yield* createAuthenticatedClient();
			const privatePluginName = `backup-settings-${suffix}`;
			const privateSettingKey = `backupPreference${suffix.replaceAll("-", "")}`;
			const privateSettingsSchema: NonNullable<PluginManifest["userSettingsSchema"]> = {
				unknownKeys: "strict",
				fields: {
					[privateSettingKey]: {
						type: "boolean",
						label: manifestText("Backup preference"),
						description: "Private plugin backup preference",
					},
				},
			};
			const basePrivateSettingsManifest = testPluginManifest({ pluginSlug: privatePluginName });
			const privateSettingsManifest: PluginManifest = {
				...basePrivateSettingsManifest,
				userSettingsSchema: privateSettingsSchema,
				metadata: {
					...basePrivateSettingsManifest.metadata,
					name: manifestText("Backup private settings fixture"),
				},
			};
			const pluginPackage = yield* compilePluginPackage({
				files: {},
				manifest: privateSettingsManifest,
			});
			const privatePlugin = yield* installPrivatePluginPackage({
				config: {},
				pluginPackage,
				client: source.client,
			});
			yield* settledPrivateInstallation(source.client, privatePlugin.id);
			const sourcePluginSettings = yield* getPluginUserSettings(source.client);
			const mediaSettings = requireSettingsForField(sourcePluginSettings, "allowNsfw");
			yield* source.client.call((c) =>
				c.plugins.saveUserSettings({
					payload: { allowNsfw: true },
					params: { installationId: mediaSettings.id },
				}),
			);
			const privateSettings = requireSettingsForField(sourcePluginSettings, privateSettingKey);
			yield* source.client.call((c) =>
				c.plugins.saveUserSettings({
					payload: { [privateSettingKey]: true },
					params: { installationId: privateSettings.id },
				}),
			);
			const sourcePluginInstallation = yield* findPluginInstallationByPackage(source.client, {
				scope: "system",
				packageId: systemPlugin.manifest.metadata.packageId,
			});
			const pluginOwnedView = requirePresent(
				(yield* listSavedViews(source.client, {
					pluginId: systemPlugin.pluginId,
					installationId: sourcePluginInstallation.installationId,
				})).find(({ slug }) => slug === pluginViewSlug),
				"Plugin-owned backup view is missing",
			);
			const clonedPluginView = yield* cloneSavedView(source.client, pluginOwnedView.reference);
			const clonedPluginViewRecord = yield* findSavedViewById(source.client, clonedPluginView.id);
			const sourceMediaInstallation = yield* findPluginInstallationByPackage(source.client, {
				scope: "system",
				packageId: mediaPlugin.metadata.packageId,
			});
			yield* setPluginHomeView(
				source.client,
				sourceMediaInstallation.installationId,
				clonedPluginViewRecord.reference,
			);

			const firstProperties = {
				details: {
					note: null,
					tags: ["first", "portable"],
					metrics: { score: 9.5, checkpoints: [1, 3, 8] },
				},
			};
			const secondProperties = { details: { tags: [], metrics: null, note: "second" } };
			const firstEntity = yield* createEntity(source.client, {
				properties: firstProperties,
				name: "First Portable Entity",
				entitySchema: entitySchema.reference,
			});
			const secondEntity = yield* createEntity(source.client, {
				properties: secondProperties,
				name: "Second Portable Entity",
				entitySchema: entitySchema.reference,
			});
			const relationshipProperties = { weight: 7, labels: ["primary", "portable"] };
			yield* createRelationship(source.client, {
				sourceEntityId: firstEntity.id,
				targetEntityId: secondEntity.id,
				properties: relationshipProperties,
				relationshipSchema: relationshipSchema.reference,
			});

			const olderOccurredAt = "2026-02-03T04:05:06.000Z";
			const newerOccurredAt = "2026-02-04T04:05:06.000Z";
			const olderProperties = { sequence: 1, labels: ["older"], context: { note: null } };
			const newerProperties = {
				sequence: 2,
				context: { note: "latest" },
				labels: ["newer", "ordered"],
			};
			const createdEvents = yield* source.client.call((c) =>
				c.events.create({
					payload: [
						{
							entityId: firstEntity.id,
							occurredAt: olderOccurredAt,
							properties: olderProperties,
							eventSchemaSlug: eventSchema.id,
						},
						{
							entityId: firstEntity.id,
							occurredAt: newerOccurredAt,
							properties: newerProperties,
							eventSchemaSlug: eventSchema.id,
						},
					],
				}),
			);
			expect(createdEvents.failure).toBeNull();
			const olderOutcome = createdEvents.outcomes.find(({ index }) => index === 0);
			const newerOutcome = createdEvents.outcomes.find(({ index }) => index === 1);
			assert(olderOutcome?.status === "written");
			assert(newerOutcome?.status === "written");

			const builtinView = yield* findBuiltinSavedView(source.client, {
				kind: "plugin",
				slug: "all-people",
				pluginId: sourceMediaInstallation.pluginId,
			});
			const targetMediaInstallation = yield* findPluginInstallationByPackage(target.client, {
				scope: "system",
				packageId: mediaPlugin.metadata.packageId,
			});
			expect(
				(yield* getSavedView(target.client, {
					kind: "plugin",
					slug: builtinView.slug,
					pluginId: targetMediaInstallation.pluginId,
				})).isHidden,
			).toBe(false);
			yield* source.client.call((c) =>
				c.savedViews.update({ payload: { isHidden: true, reference: builtinView.reference } }),
			);

			const sourceSubscriptions = yield* listNotificationSubscriptions(source.client);
			const notificationSubscription = requirePresent(
				sourceSubscriptions.find(({ signalSchemaSlug }) => signalSchemaSlug === "review.created"),
				"Missing default review notification subscription",
			);
			expect(
				yield* setNotificationRuleActive(source.client, notificationSubscription.id, false),
			).toEqual({ id: notificationSubscription.id });
			expect(
				requirePresent(
					yield* getNotificationSubscription(source.client, notificationSubscription.id),
					"Source notification subscription is missing",
				).isActive,
			).toBe(false);
			yield* updatePluginState(source.client, sourceMediaInstallation.installationId, {
				sortOrder: 73,
				isHidden: true,
			});
			const exportedMediaInstallation = yield* findPluginInstallationByPackage(source.client, {
				scope: "system",
				packageId: mediaPlugin.metadata.packageId,
			});
			expect(exportedMediaInstallation).toMatchObject({ sortOrder: 73, isHidden: true });

			const { bytes } = yield* exportAndDownloadBackup(source.client);
			yield* deleteUserAndWait(source.userId);
			const restored = yield* restoreBackup(target.client, bytes);
			assertCompleted(restored.run, "backup restore");
			const restoredPluginSettings = yield* getPluginUserSettings(target.client);
			expect(requireSettingsForField(restoredPluginSettings, "allowNsfw").settings).toMatchObject({
				allowNsfw: true,
			});
			expect(requireSettingsForField(restoredPluginSettings, privateSettingKey).settings).toEqual({
				[privateSettingKey]: true,
			});
			const restoredSystemPlugin = yield* findPluginInstallationByPackage(target.client, {
				scope: "system",
				packageId: systemPlugin.manifest.metadata.packageId,
			});
			const restoredEntitySchemaReference = {
				slug: entitySchema.schemaId,
				owner: definitionOwner(restoredSystemPlugin.pluginId),
			};

			const findRestored = (name: string) =>
				findEntityIdByName(target.client, { name, entitySchema: restoredEntitySchemaReference });
			const [restoredFirstId, restoredSecondId] = yield* Effect.all([
				findRestored(firstEntity.name),
				findRestored(secondEntity.name),
			]);
			const restoredFirst = yield* getEntity(target.client, restoredFirstId);
			const restoredSecond = yield* getEntity(target.client, restoredSecondId);
			expect(restoredFirst).toMatchObject({
				name: firstEntity.name,
				properties: firstProperties,
				entitySchemaSlug: entitySchema.schemaId,
			});
			expect(restoredSecond).toMatchObject({
				name: secondEntity.name,
				properties: secondProperties,
				entitySchemaSlug: entitySchema.schemaId,
			});
			expect(
				yield* findRelationshipBySchema(target.client, {
					sourceEntityId: restoredFirstId,
					targetEntityId: restoredSecondId,
					owner: restoredEntitySchemaReference.owner,
					relationshipSchemaSlug: relationshipSchema.id,
				}),
			).toEqual({
				sourceEntityId: restoredFirstId,
				targetEntityId: restoredSecondId,
				properties: relationshipProperties,
			});

			const restoredEvents = yield* listEventsForEntity(
				target.client,
				restoredFirstId,
				undefined,
				100,
			);
			expect(restoredEvents).toEqual<unknown>([
				{
					id: anyOf(String),
					sessionEntityId: undefined,
					occurredAt: newerOccurredAt,
					properties: newerProperties,
					eventSchemaSlug: eventSchema.id,
				},
				{
					id: anyOf(String),
					sessionEntityId: undefined,
					occurredAt: olderOccurredAt,
					properties: olderProperties,
					eventSchemaSlug: eventSchema.id,
				},
			]);

			const restoredEntitySchema = yield* getEntitySchema(
				target.client,
				restoredEntitySchemaReference,
			);
			expect(restoredEntitySchema).toMatchObject({
				slug: entitySchema.schemaId,
				propertiesSchema: entityPropertiesSchema,
				name: manifestText("Backup Round Trip Item"),
			});
			const restoredEventSchema = requirePresent(
				(yield* listEventSchemas(target.client, restoredEntitySchemaReference)).find(
					({ slug }) => slug === eventSchema.id,
				),
				"Restored event schema is not installed",
			);
			expect(restoredEventSchema.propertiesSchema).toMatchObject(eventSchema.propertiesSchema);
			const restoredRelationshipSchema = requirePresent(
				(yield* listRelationshipSchemas(target.client, {
					slugs: [relationshipSchema.id],
					owner: definitionOwner(restoredSystemPlugin.pluginId),
				}))[0],
				"Restored relationship schema is not installed",
			);
			expect(restoredRelationshipSchema).toMatchObject({
				slug: relationshipSchema.id,
				sourceEntitySchemaSlug: entitySchema.schemaId,
				targetEntitySchemaSlug: entitySchema.schemaId,
				propertiesSchema: relationshipSchema.propertiesSchema,
			});

			const restoredView = yield* getSavedView(target.client, {
				kind: "plugin",
				slug: builtinView.slug,
				pluginId: targetMediaInstallation.pluginId,
			});
			expect(restoredView).toMatchObject({ isHidden: true, slug: builtinView.slug });
			const restoredMediaInstallation = yield* findPluginInstallationByPackage(target.client, {
				scope: "system",
				packageId: mediaPlugin.metadata.packageId,
			});
			const restoredPluginViewReference = requirePresent(
				restoredMediaInstallation.homeSavedView,
				"Restored media home view is missing",
			);
			const restoredPluginView = yield* getSavedView(target.client, restoredPluginViewReference);
			expect(restoredPluginView).toMatchObject({
				settings: {},
				dataSources: null,
				renderer: { kind: "plugin", exportName: "backup-page" },
			});
			const restoredSubscriptions = yield* listNotificationSubscriptions(target.client);
			expect(
				requirePresent(
					restoredSubscriptions.find(
						({ signalSchemaSlug }) =>
							signalSchemaSlug === notificationSubscription.signalSchemaSlug,
					),
					"Restored notification subscription is missing",
				),
			).toMatchObject({
				isActive: false,
				signalSchemaSlug: notificationSubscription.signalSchemaSlug,
			});
			expect(restoredMediaInstallation).toMatchObject({
				packageId: "ryot/media",
				health: exportedMediaInstallation.health,
				isHidden: exportedMediaInstallation.isHidden,
				sortOrder: exportedMediaInstallation.sortOrder,
				healthReason: exportedMediaInstallation.healthReason,
				isInitialized: exportedMediaInstallation.isInitialized,
				incompatibilityReason: exportedMediaInstallation.incompatibilityReason,
			});

			const rejected = yield* Effect.flip(restoreBackup(target.client, bytes));
			assertTaggedError(rejected, "BackupConflict");
			expect(rejected.reason).toEqual({ category: "events", code: "account-not-clean" });
		}),
	);

	it.live("maps an existing global provider entity by portable natural identity", () =>
		Effect.gen(function* () {
			const suffix = yield* randomUuid;
			const externalId = `backup-provider-entity-${suffix}`;
			const pluginSlug = `backup-provider-plugin-${suffix}`;
			const entitySchemaSlug = `backup-provider-entity-${suffix}`;
			const providerSlug = `${entitySchemaSlug}.provider`;
			const providerEntry = `backend/providers/${providerSlug}/provider.sandbox.ts`;
			const archivedProperties = { description: "Archived provider state" };
			const shelfSchemaSlug = EntitySchemaSlug.make("shelf");
			const onShelfSlug = RelationshipSchemaSlug.make("on-shelf");
			const installProvider = (name: string, properties: { description: string }) => {
				const scriptSource = providerSandboxSource({
					slug: providerSlug,
					entitySchema: entitySchemaSlug,
					operations: [
						{ operation: "details", result: fakeProviderDetailsResult({ name, properties }) },
					],
				});
				return installTestPluginBundle({
					pluginSlug,
					scope: "system",
					files: { [providerEntry]: scriptSource },
					scripts: [{ ...providerSandboxScript(scriptSource), entry: providerEntry }],
					providers: [
						{
							slug: providerSlug,
							information: { source: "e2e" },
							name: manifestText("Backup Provider"),
							rootEntitySchemaSlug: entitySchemaSlug,
						},
					],
					relationshipSchemas: [
						{
							slug: onShelfSlug,
							name: manifestText("On shelf"),
							propertiesSchema: { fields: {} },
							targetEntitySchemaSlug: shelfSchemaSlug,
							sourceEntitySchemaSlug: entitySchemaSlug,
						},
					],
					entitySchemas: [
						testPluginEntitySchema({ name: "Backup Shelf", slug: shelfSchemaSlug }),
						{
							icon: "book",
							eventSchemas: [],
							slug: entitySchemaSlug,
							name: manifestText("Backup Provider Item"),
							propertiesSchema: {
								fields: {
									description: {
										type: "string" as const,
										description: "Provider state",
										label: manifestText("Description"),
									},
								},
							},
						},
					],
				});
			};
			const providerPlugin = yield* installProvider("Archived Provider Entity", archivedProperties);
			const source = yield* createAuthenticatedClient();
			const target = yield* createAuthenticatedClient();
			const updater = yield* createAuthenticatedClient();
			const installedSchema = yield* getEntitySchema(source.client, {
				slug: EntitySchemaSlug.make(entitySchemaSlug),
				owner: definitionOwner(providerPlugin.pluginId),
			});
			const providerId = requirePresent(
				installedSchema.providers[0]?.providerId,
				"Installed backup provider ID is missing",
			);
			const archivedImport = yield* enqueueProviderEntityImport(source.client, {
				externalId,
				providerId,
			});
			const archivedResult = yield* pollProviderEntityImportResult(
				source.client,
				archivedImport.jobId,
			);
			assertCompleted(archivedResult, "archived provider entity import");
			const providerOwner = definitionOwner(providerPlugin.pluginId);
			const shelf = yield* createEntity(source.client, {
				properties: {},
				name: "Backup shelf",
				entitySchema: { owner: providerOwner, slug: shelfSchemaSlug },
			});
			yield* createRelationship(source.client, {
				properties: {},
				targetEntityId: shelf.id,
				sourceEntityId: archivedResult.data.id,
				relationshipSchema: { slug: onShelfSlug, owner: providerOwner },
			});
			const { bytes } = yield* exportAndDownloadBackup(source.client);
			yield* deleteUserAndWait(source.userId);

			const existingBeforeRestore = yield* getEntity(updater.client, archivedResult.data.id);

			const restored = yield* restoreBackup(target.client, bytes);
			assertCompleted(restored.run, "provider natural-identity restore");
			const globalEntity = yield* getGlobalEntityByProvenance(target.client, {
				externalId,
				providerId,
				entitySchemaSlug,
			});
			expect(globalEntity).toMatchObject({
				id: archivedResult.data.id,
				name: existingBeforeRestore.name,
			});
			const existingAfterRestore = yield* getEntity(target.client, globalEntity.id);
			expect(existingAfterRestore.properties).toEqual(existingBeforeRestore.properties);
			const restoredShelfId = yield* findEntityIdByName(target.client, {
				name: shelf.name,
				entitySchema: { owner: providerOwner, slug: shelfSchemaSlug },
			});
			expect(
				yield* findRelationshipBySchema(target.client, {
					owner: providerOwner,
					targetEntityId: restoredShelfId,
					sourceEntityId: globalEntity.id,
					relationshipSchemaSlug: onShelfSlug,
				}),
			).toMatchObject({ sourceEntityId: globalEntity.id, targetEntityId: restoredShelfId });
		}),
	);

	it.live("restores a kernel-owned Data webhook and accepts new submissions", () =>
		Effect.gen(function* () {
			const source = yield* createAuthenticatedClient();
			const target = yield* createAuthenticatedClient();
			yield* createIntegration(source.client, {
				providerSpecifics: {},
				name: "Native backup webhook",
				provider: dataJsonSourceReference,
			});
			const { bytes } = yield* exportAndDownloadBackup(source.client);
			yield* deleteUserAndWait(source.userId);
			const restored = yield* restoreBackup(target.client, bytes);
			assertCompleted(restored.run, "Data webhook restore");
			const integrations = yield* listIntegrations(target.client, { provider: "data-json" });
			expect(integrations).toHaveLength(1);
			const [restoredIntegration] = integrations;
			assertPresent(restoredIntegration, "Restored Data webhook is missing");
			expect(restoredIntegration).toMatchObject({
				pluginId: null,
				isDisabled: false,
				name: "Native backup webhook",
			});
			const name = `Restored data collection ${yield* randomUuid}`;
			const runId = yield* sendDataWebhook(
				target.client,
				restoredIntegration,
				{
					events: [],
					relationships: [],
					entities: [
						{
							name,
							kind: "custom",
							properties: {},
							key: "collection",
							entitySchema: {
								owner: { kind: "kernel" },
								slug: EntitySchemaSlug.make("collection"),
							},
						},
					],
				},
				"after-restore",
			);
			const run = yield* pollImportRunUntilTerminal(target.client, runId);
			expect(run).toMatchObject({
				status: "completed",
				summary: [
					{
						unit: "entities",
						recordKind: "entity",
						counts: { created: 1, updated: 0, skipped: 0, unchanged: 0, unsuccessful: 0 },
					},
				],
			});
			expect(yield* listImportedEntityNames(target.client, "collection")).toContain(name);
		}),
	);
});
