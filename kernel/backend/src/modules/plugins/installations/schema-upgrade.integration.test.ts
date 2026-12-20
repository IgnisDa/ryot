import { expect } from "bun:test";

import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { PluginRequestError } from "@ryot-io/contract/modules/plugins/schemas";
import { type PluginPackageId, UserId } from "@ryot-io/contract/schema/brands";
import { fixtureManifest, manifestCatalogs, testPluginPackageId } from "@ryot-io/contract/testing";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { asc, eq } from "drizzle-orm";
import { Effect } from "effect";

import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import { PluginPendingActivationRepository } from "../activations/repository";
import { PluginIngestionLock } from "../packages/ingestion-lock";
import { archiveSource, normalizePluginPackage, normalizePluginSource } from "../packages/pipeline";
import { fixturePluginSource, recordedAsBuilt, withCatalogs } from "../source.test-support";
import { PluginInstallationService } from "./service";
import { privatePluginServiceLayer, recordedUploads } from "./service.test-support";

const owner = UserId.make("owner");
const { upload, layer: uploadsLayer } = recordedUploads("Notes");

type Fields = PluginManifest["entitySchemas"][number]["propertiesSchema"]["fields"];

/** The fixture plugin with only its item type, whose fields `fields` reshapes. */
const manifest = (packageId: PluginPackageId, fields: (fixture: Fields) => Fields = (f) => f) => {
	const fixture = fixtureManifest(packageId);
	const [notes] = fixture.entitySchemas;
	assert(notes);
	return {
		...fixture,
		hooks: [],
		scripts: [],
		signalSchemas: [],
		relationshipSchemas: [],
		entitySchemas: [
			{
				...notes,
				propertiesSchema: {
					...notes.propertiesSchema,
					fields: fields(notes.propertiesSchema.fields),
				},
			},
		],
	} satisfies PluginManifest;
};

/** The fixture plugin whose theme preference offers only `themes`. */
const withThemes = (base: PluginManifest, themes: ReadonlyArray<string>) =>
	({
		...base,
		userSettingsSchema: {
			fields: {
				theme: {
					type: "enum",
					description: "Theme",
					label: { key: "test.theme" },
					choices: { kind: "static", values: themes.map((value) => ({ value })) },
				},
			},
		},
	}) satisfies PluginManifest;

const pluginState = (packageId: PluginPackageId) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const [plugin] = yield* session.run((db) =>
			db.select().from(tables.plugin).where(eq(tables.plugin.packageId, packageId)),
		);
		assert(plugin);
		const [pending] = yield* session.run((db) =>
			db
				.select()
				.from(tables.pluginPendingActivation)
				.where(eq(tables.pluginPendingActivation.pluginId, plugin.id)),
		);
		const [active] = yield* session.run((db) =>
			db
				.select({ contentHash: tables.pluginRevision.contentHash })
				.from(tables.pluginRevision)
				.where(eq(tables.pluginRevision.id, plugin.activeRevisionId ?? "")),
		);
		assert(active);
		const items = yield* session.run((db) =>
			db
				.select({ name: tables.entity.name, properties: tables.entity.properties })
				.from(tables.entity)
				.where(eq(tables.entity.entitySchemaPluginId, plugin.id))
				.orderBy(asc(tables.entity.name)),
		);
		return { items, plugin, pending, activeHash: active.contentHash };
	});

const addItems = (
	pluginId: string,
	items: ReadonlyArray<readonly [string, Record<string, unknown>]>,
) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db
				.insert(tables.entity)
				.values(
					items.map(([name, properties]) => ({
						name,
						properties,
						userId: owner,
						entitySchemaPluginId: pluginId,
						entitySchemaSlug: "fixture-entity",
					})),
				),
		),
	);

/** Installs from the Ryot app, approving the review its inspection showed. */
const installApproved = (token: string) =>
	Effect.gen(function* () {
		const service = yield* PluginInstallationService;
		const { review } = yield* service.inspectPrivatePlugin({ userId: owner, uploadToken: token });
		const installed = yield* service.installPrivatePlugin({
			config: {},
			userId: owner,
			approver: true,
			uploadToken: token,
			approved: { changes: review.changes },
		});
		assert(installed.status === "active");
		return installed;
	});

const incompatible = (path: string, code: "enum-narrowed" | "property-removed") =>
	new PluginRequestError({ reason: { issues: [{ path, code }], code: "schema-evolution-failed" } });

layer(privatePluginServiceLayer(uploadsLayer))("private plugin schema upgrades", (it) => {
	it.effect(
		"keeps the active revision and stored values when an approved update removes a field",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const packageId = testPluginPackageId();
				const installed = yield* installApproved(upload(manifest(packageId)));
				yield* addItems(installed.pluginId, [["First", { kind: "two", name: "first" }]]);
				const before = yield* pluginState(packageId);
				const candidate = manifest(packageId, ({ name: _name, ...fields }) => fields);
				assertExitFails(
					yield* Effect.exit(
						service.updatePrivatePlugin({
							userId: owner,
							approver: true,
							approved: { changes: [] },
							installationId: installed.id,
							uploadToken: upload(candidate),
							contentHash: before.activeHash,
						}),
					),
					incompatible("entity:fixture-entity.name", "property-removed"),
				);
				expect(yield* pluginState(packageId)).toEqual(before);

				const additive = manifest(packageId, (fields) => ({
					...fields,
					rating: { type: "number", description: "Rating", label: { key: "test.rating" } },
				}));
				const pushed = yield* service.pushPrivatePlugin({
					userId: owner,
					uploadToken: upload(additive),
				});
				expect(pushed.status).toBe("active");
				const after = yield* pluginState(packageId);
				expect(after.activeHash).toBe(pushed.contentHash);
				expect(after.items).toEqual(before.items);
				expect(after.pending).toBeUndefined();
			}),
		testTimeout,
	);

	it.effect(
		"checks compatibility again when approving a staged update",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const database = yield* DatabaseSession;
				const ingestion = yield* PluginIngestionLock;
				const pendingActivations = yield* PluginPendingActivationRepository;
				const packageId = testPluginPackageId();
				const installed = yield* installApproved(upload(manifest(packageId)));
				const before = yield* pluginState(packageId);
				const candidate = manifest(packageId, ({ name: _name, ...fields }) => fields);
				const built = recordedAsBuilt(
					withCatalogs({ manifest: candidate, compiledScripts: [], source: fixturePluginSource }),
				);
				const normalized = normalizePluginPackage(
					yield* normalizePluginSource(built.manifest, archiveSource(built)),
				);
				const pending = yield* database.transaction(
					Effect.gen(function* () {
						const staged = yield* ingestion.stageUserPlugin(normalized, {
							scope: "user",
							ownerId: owner,
							pluginId: installed.pluginId,
						});
						return yield* pendingActivations.upsert({
							source: "push",
							ownerUserId: owner,
							pluginId: staged.pluginId,
							revisionId: staged.pluginRevisionId,
							baseRevisionId: before.plugin.activeRevisionId,
							review: {
								changes: [],
								metadata: candidate.metadata,
								catalogs: manifestCatalogs(candidate),
							},
						});
					}),
				);
				assertExitFails(
					yield* Effect.exit(
						service.approvePendingActivation({
							userId: owner,
							firstParty: true,
							pendingActivationId: pending.id,
							reviewRevision: pending.reviewRevision,
						}),
					),
					incompatible("entity:fixture-entity.name", "property-removed"),
				);
				const after = yield* pluginState(packageId);
				expect(after.activeHash).toBe(before.activeHash);
				expect(after.pending?.id).toBe(pending.id);
			}),
		testTimeout,
	);

	it.effect(
		"rejects a reinstall that narrows a saved setting and preserves the previous selection",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const packageId = testPluginPackageId();
				const base = withThemes(manifest(packageId), ["light", "dark"]);
				const installed = yield* installApproved(upload(base));
				const session = yield* DatabaseSession;
				yield* session.run((db) =>
					db
						.update(tables.pluginInstallation)
						.set({ userSettings: { theme: "light" } })
						.where(eq(tables.pluginInstallation.id, installed.id)),
				);
				yield* service.uninstallPlugin(owner, installed.id, installed.activationId);
				const before = yield* pluginState(packageId);
				assertExitFails(
					yield* Effect.exit(
						service.pushPrivatePlugin({
							userId: owner,
							uploadToken: upload(withThemes(base, ["dark"])),
						}),
					),
					incompatible("userSettings.theme", "enum-narrowed"),
				);
				expect(yield* pluginState(packageId)).toEqual(before);

				const reinstalled = yield* installApproved(
					upload(withThemes(base, ["light", "dark", "auto"])),
				);
				expect(reinstalled.id).toBe(installed.id);
				const [installation] = yield* session.run((db) =>
					db
						.select({ userSettings: tables.pluginInstallation.userSettings })
						.from(tables.pluginInstallation)
						.where(eq(tables.pluginInstallation.id, reinstalled.id)),
				);
				expect(installation?.userSettings).toEqual({ theme: "light" });
			}),
		testTimeout,
	);
});
