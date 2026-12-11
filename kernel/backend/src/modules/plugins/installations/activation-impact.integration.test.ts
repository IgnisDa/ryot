import { expect } from "bun:test";

import { DbError } from "@ryot-io/contract/errors";
import { COLLECTION_MEMBERSHIP_SLUG } from "@ryot-io/contract/modules/collections/membership";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { PluginConflictError, PluginRequestError } from "@ryot-io/contract/modules/plugins/schemas";
import type { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { fixtureManifest, testPluginPackageId } from "@ryot-io/contract/testing";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { asc, eq, sql } from "drizzle-orm";
import { Effect, Layer } from "effect";

import { PluginActivationRetirementsLive } from "#modules/changes/layer";
import { userId as owner } from "#modules/relationships/lifecycle.test-support";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import { PluginActivationRetirements } from "../activations/retirements";
import { PLUGIN_DATA_IMPACT_LIMIT } from "../authority/data-impact";
import { PluginInstallationService } from "./service";
import { recordedUploads, retiringPluginServiceLayer } from "./service.test-support";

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

const withoutName = ({ name: _name, ...fields }: Fields) => fields;

/** The fixture plugin with a second item type, whose items group the first type's events. */
const withSessions = (packageId: PluginPackageId) => {
	const base = manifest(packageId);
	const [notes] = base.entitySchemas;
	assert(notes);
	return {
		...base,
		entitySchemas: [
			notes,
			{ ...notes, eventSchemas: [], slug: "fixture-session", name: { key: "test.session" } },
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

/** Makes the item kind required, with only `choices`. */
const requiredKind = (choices: ReadonlyArray<string>) => (fields: Fields) => {
	const { kind } = fields;
	assert(kind?.type === "enum");
	return {
		...fields,
		kind: {
			...kind,
			validation: { required: true as const },
			choices: { kind: "static" as const, values: choices.map((value) => ({ value })) },
		},
	};
};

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

/**
 * Adds a session item, an item with two events in that session, and a collection holding the
 * session item.
 */
const addSessionItems = (pluginId: string) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			Effect.gen(function* () {
				const [sessionItem, item, collection] = yield* db
					.insert(tables.entity)
					.values([
						{
							userId: owner,
							name: "Session",
							entitySchemaPluginId: pluginId,
							entitySchemaSlug: "fixture-session",
						},
						{
							userId: owner,
							name: "Logged",
							entitySchemaPluginId: pluginId,
							entitySchemaSlug: "fixture-entity",
						},
						{ userId: owner, name: `Favorites ${pluginId}`, entitySchemaSlug: "collection" },
					])
					.returning({ id: tables.entity.id });
				assert(sessionItem && item && collection);
				yield* db
					.insert(tables.event)
					.values(
						[0, 1].map((index) => ({
							userId: owner,
							entityId: item.id,
							eventSchemaSlug: "changed",
							eventSchemaPluginId: pluginId,
							sessionEntityId: sessionItem.id,
							occurredAt: new Date(Date.UTC(2026, 0, 1) + index),
						})),
					);
				yield* db
					.insert(tables.relationship)
					.values({
						userId: owner,
						properties: { rank: 0 },
						targetEntityId: collection.id,
						sourceEntityId: sessionItem.id,
						relationshipSchemaSlug: COLLECTION_MEMBERSHIP_SLUG,
					});
				return { item: item.id, session: sessionItem.id };
			}),
		),
	);

/** The events and collection entries `addSessionItems` linked to its session item. */
const sessionRows = (linked: { readonly item: string; readonly session: string }) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			Effect.all({
				events: db
					.select({ id: tables.event.id })
					.from(tables.event)
					.where(eq(tables.event.entityId, linked.item)),
				memberships: db
					.select({ id: tables.relationship.id })
					.from(tables.relationship)
					.where(eq(tables.relationship.sourceEntityId, linked.session)),
			}),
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
			approved: { impact: review.impact, changes: review.changes },
		});
		assert(installed.status === "active");
		return installed;
	});

const push = (token: string) =>
	Effect.flatMap(PluginInstallationService, (service) =>
		service.pushPrivatePlugin({ userId: owner, uploadToken: token }),
	);

/** Installs the plugin with three items, two of them named, and pushes the revision removing names. */
const pendingNameRemoval = Effect.gen(function* () {
	const packageId = testPluginPackageId();
	const installed = yield* installApproved(upload(manifest(packageId)));
	yield* addItems(installed.pluginId, [
		["First", { kind: "one", name: "first" }],
		["Second", { name: "second" }],
		["Third", { kind: "two" }],
	]);
	const before = yield* pluginState(packageId);
	const pushed = yield* push(upload(manifest(packageId, withoutName)));
	expect(pushed.status).toBe("pending");
	const { pending } = yield* pluginState(packageId);
	assert(pending);
	return { before, pending, packageId, installed };
});

const approve = (pending: { readonly id: string; readonly reviewRevision: number }) =>
	Effect.flatMap(PluginInstallationService, (service) =>
		service.approvePendingActivation({
			userId: owner,
			firstParty: true,
			pendingActivationId: pending.id,
			reviewRevision: pending.reviewRevision,
		}),
	);

const counted = (impact: ReadonlyArray<{ readonly kind: string; readonly count: number }>) =>
	impact.map(({ kind, count }) => ({ kind, count }));

const stale = new PluginConflictError({ reason: { code: "activation-review-stale" } });

layer(retiringPluginServiceLayer(uploadsLayer, PluginActivationRetirementsLive))(
	"private plugin activation with data impact",
	(it) => {
		it.effect(
			"shows how many items lose a removed property and strips it from every item once approved",
			() =>
				Effect.gen(function* () {
					const { pending, packageId, installed } = yield* pendingNameRemoval;
					expect(counted(pending.review.impact)).toEqual([{ count: 2, kind: "property-removed" }]);

					expect(yield* approve(pending)).toEqual({
						id: installed.id,
						pluginId: installed.pluginId,
					});
					const approved = yield* pluginState(packageId);
					expect(approved.pending).toBeUndefined();
					expect(approved.plugin.activeRevisionId).toBe(pending.revisionId);
					expect(approved.items).toEqual([
						{ name: "First", properties: { kind: "one" } },
						{ properties: {}, name: "Second" },
						{ name: "Third", properties: { kind: "two" } },
					]);
				}),
			testTimeout,
		);

		it.effect(
			"returns an approval to pending with the new count when items were added since",
			() =>
				Effect.gen(function* () {
					const { before, pending, packageId, installed } = yield* pendingNameRemoval;
					yield* addItems(installed.pluginId, [["Fourth", { name: "fourth" }]]);

					expect(yield* Effect.flip(approve(pending))).toEqual(stale);
					const returned = yield* pluginState(packageId);
					expect(returned.plugin.activeRevisionId).toBe(before.plugin.activeRevisionId);
					expect(returned.items).toEqual([
						{ name: "First", properties: { kind: "one", name: "first" } },
						{ name: "Fourth", properties: { name: "fourth" } },
						{ name: "Second", properties: { name: "second" } },
						{ name: "Third", properties: { kind: "two" } },
					]);
					assert(returned.pending);
					expect(returned.pending.reviewRevision).toBe(pending.reviewRevision + 1);
					expect(counted(returned.pending.review.impact)).toEqual([
						{ count: 3, kind: "property-removed" },
					]);

					yield* approve(returned.pending);
					const approved = yield* pluginState(packageId);
					expect(approved.plugin.activeRevisionId).toBe(pending.revisionId);
					expect(approved.items.filter(({ properties }) => "name" in properties)).toEqual([]);
				}),
			testTimeout,
		);

		it.effect(
			"activates a workspace build once an approval covers its recounted data impact, keeping the draft",
			() =>
				Effect.gen(function* () {
					const service = yield* PluginInstallationService;
					const session = yield* DatabaseSession;
					const { before, pending, packageId, installed } = yield* pendingNameRemoval;
					const workspaceOf = session.run((db) =>
						db
							.select()
							.from(tables.pluginWorkspace)
							.where(eq(tables.pluginWorkspace.pluginId, installed.pluginId)),
					);
					const [workspace] = yield* workspaceOf;
					assert(workspace?.builtDraftRevision != null);
					expect(workspace.builtRevisionId).toBe(pending.revisionId);
					const draft = {
						userId: owner,
						pluginId: installed.pluginId,
						draftRevision: workspace.builtDraftRevision,
					};
					const reviewed = yield* service.reviewDraft(draft);
					expect(counted(reviewed.impact)).toEqual([{ count: 2, kind: "property-removed" }]);
					const activate = (approved: Pick<typeof reviewed, "impact" | "changes">) =>
						service.activateDraft({ ...draft, approved, approver: true });

					yield* addItems(installed.pluginId, [["Fourth", { name: "fourth" }]]);
					expect(yield* Effect.flip(activate(reviewed))).toEqual(stale);
					const refused = yield* pluginState(packageId);
					expect(refused.plugin.activeRevisionId).toBe(before.plugin.activeRevisionId);
					expect(refused.items.filter(({ properties }) => "name" in properties)).toHaveLength(3);

					const recounted = yield* service.reviewDraft(draft);
					expect(counted(recounted.impact)).toEqual([{ count: 3, kind: "property-removed" }]);
					const activated = yield* activate(recounted);
					const approved = yield* pluginState(packageId);
					expect(activated).toEqual({ status: "active", contentHash: approved.activeHash });
					expect(approved.pending).toBeUndefined();
					expect(approved.plugin.activeRevisionId).toBe(pending.revisionId);
					expect(approved.items.filter(({ properties }) => "name" in properties)).toEqual([]);
					expect(yield* workspaceOf).toEqual([workspace]);
					expect(yield* activate(recounted)).toEqual(activated);
				}),
			testTimeout,
		);

		it.effect(
			"applies a first-party update whose approval covers its data impact",
			() =>
				Effect.gen(function* () {
					const service = yield* PluginInstallationService;
					const packageId = testPluginPackageId();
					const installed = yield* installApproved(upload(manifest(packageId)));
					yield* addItems(installed.pluginId, [["First", { name: "first" }]]);
					const before = yield* pluginState(packageId);
					const token = upload(manifest(packageId, withoutName));
					const { review } = yield* service.inspectPrivatePlugin({
						userId: owner,
						uploadToken: token,
						installationId: installed.id,
					});
					expect(counted(review.impact)).toEqual([{ count: 1, kind: "property-removed" }]);
					const update = (approved: Pick<typeof review, "impact" | "changes">) =>
						service.updatePrivatePlugin({
							approved,
							userId: owner,
							approver: true,
							uploadToken: token,
							installationId: installed.id,
							contentHash: before.activeHash,
						});

					expect(yield* Effect.flip(update({ impact: [], changes: review.changes }))).toEqual(
						stale,
					);
					expect((yield* pluginState(packageId)).items).toEqual(before.items);

					expect(yield* update(review)).toEqual({
						status: "active",
						id: installed.id,
						pluginId: installed.pluginId,
					});
					const updated = yield* pluginState(packageId);
					expect(updated.plugin.activeRevisionId).not.toBe(before.plugin.activeRevisionId);
					expect(updated.items).toEqual([{ name: "First", properties: {} }]);
				}),
			testTimeout,
		);

		it.effect(
			"refuses a required property no default can backfill",
			() =>
				Effect.gen(function* () {
					const packageId = testPluginPackageId();
					yield* installApproved(upload(manifest(packageId, requiredKind(["one", "two"]))));
					const before = yield* pluginState(packageId);

					expect(
						yield* Effect.flip(push(upload(manifest(packageId, requiredKind(["one"]))))),
					).toEqual(
						new PluginRequestError({
							reason: {
								code: "schema-evolution-failed",
								issues: [{ code: "enum-narrowed", path: "entity:fixture-entity.kind" }],
							},
						}),
					);
					const required = manifest(packageId, (fields) => {
						const { name } = fields;
						assert(name?.type === "string");
						return {
							...requiredKind(["one", "two"])(fields),
							name: { ...name, validation: { required: true as const } },
						};
					});
					expect(yield* Effect.flip(push(upload(required)))).toEqual(
						new PluginRequestError({
							reason: {
								code: "schema-evolution-failed",
								issues: [{ code: "required-property-added", path: "entity:fixture-entity.name" }],
							},
						}),
					);
					const after = yield* pluginState(packageId);
					expect(after.pending).toBeUndefined();
					expect(after.plugin.activeRevisionId).toBe(before.plugin.activeRevisionId);
				}),
			testTimeout,
		);

		it.effect(
			"counts and deletes the events and collection entries linked to a removed type's items",
			() =>
				Effect.gen(function* () {
					const packageId = testPluginPackageId();
					const installed = yield* installApproved(upload(withSessions(packageId)));
					const linked = yield* addSessionItems(installed.pluginId);
					expect((yield* sessionRows(linked)).events).toHaveLength(2);

					expect((yield* push(upload(manifest(packageId)))).status).toBe("pending");
					const { pending } = yield* pluginState(packageId);
					assert(pending);
					expect(counted(pending.review.impact)).toEqual([
						{ count: 1, kind: "type-removed" },
						{ count: 2, kind: "linked-events-removed" },
						{ count: 1, kind: "collection-memberships-removed" },
					]);

					yield* approve(pending);
					expect(yield* sessionRows(linked)).toEqual({ events: [], memberships: [] });
					expect((yield* pluginState(packageId)).items).toEqual([
						{ name: "Logged", properties: {} },
					]);
				}),
			testTimeout,
		);

		it.effect(
			"refuses removing a type whose items another plugin's data links to",
			() =>
				Effect.gen(function* () {
					const packageId = testPluginPackageId();
					const installed = yield* installApproved(upload(withSessions(packageId)));
					const linked = yield* addSessionItems(installed.pluginId);
					const other = yield* installApproved(upload(manifest(testPluginPackageId())));
					const session = yield* DatabaseSession;
					yield* session.run((db) =>
						Effect.gen(function* () {
							const [foreign] = yield* db
								.insert(tables.entity)
								.values({
									userId: owner,
									name: "Foreign",
									entitySchemaSlug: "fixture-entity",
									entitySchemaPluginId: other.pluginId,
								})
								.returning({ id: tables.entity.id });
							assert(foreign);
							yield* db
								.insert(tables.relationship)
								.values({
									userId: owner,
									sourceEntityId: foreign.id,
									targetEntityId: linked.session,
									relationshipSchemaSlug: "fixture-link",
									relationshipSchemaPluginId: other.pluginId,
								});
						}),
					);

					expect(yield* Effect.flip(push(upload(manifest(packageId))))).toEqual(
						new PluginRequestError({ reason: { code: "data-used-by-other-plugins" } }),
					);
					const after = yield* pluginState(packageId);
					expect(after.pending).toBeUndefined();
					expect(after.items.map(({ name }) => name)).toEqual(["Logged", "Session"]);
				}),
			testTimeout,
		);

		it.effect(
			"reviews a reinstall as an update of the last revision and clears what no longer fits",
			() =>
				Effect.gen(function* () {
					const service = yield* PluginInstallationService;
					const packageId = testPluginPackageId();
					const installed = yield* installApproved(
						upload(withThemes(manifest(packageId), ["light", "dark"])),
					);
					const session = yield* DatabaseSession;
					yield* session.run((db) =>
						db
							.update(tables.pluginInstallation)
							.set({ userSettings: { theme: "light" } })
							.where(eq(tables.pluginInstallation.id, installed.id)),
					);
					yield* service.uninstallPlugin(owner, installed.id, installed.activationId);
					const uninstalled = yield* pluginState(packageId);
					expect(uninstalled.plugin.status).toBe("inactive");

					expect(
						(yield* push(upload(withThemes(manifest(packageId, withoutName), ["dark"])))).status,
					).toBe("pending");
					const { pending } = yield* pluginState(packageId);
					assert(pending);
					expect(pending.baseRevisionId).toBe(uninstalled.plugin.activeRevisionId);
					expect(pending.review.changes).toEqual([]);
					expect(counted(pending.review.impact)).toEqual([{ count: 1, kind: "settings-dropped" }]);

					expect((yield* approve(pending)).id).toBe(installed.id);
					const reinstalled = yield* pluginState(packageId);
					expect(reinstalled.plugin.status).toBe("active");
					expect(reinstalled.plugin.activeRevisionId).toBe(pending.revisionId);
					const [installation] = yield* session.run((db) =>
						db
							.select({
								userSettings: tables.pluginInstallation.userSettings,
								uninstalledAt: tables.pluginInstallation.uninstalledAt,
							})
							.from(tables.pluginInstallation)
							.where(eq(tables.pluginInstallation.id, installed.id)),
					);
					expect(installation).toEqual({ userSettings: {}, uninstalledAt: null });
				}),
			testTimeout,
		);

		it.effect(
			"refuses an activation that would rewrite more items than one activation may",
			() =>
				Effect.gen(function* () {
					const packageId = testPluginPackageId();
					const installed = yield* installApproved(upload(manifest(packageId)));
					const session = yield* DatabaseSession;
					yield* session.run((db) =>
						db.execute(
							sql`insert into entity (id, name, user_id, properties, entity_schema_slug, entity_schema_plugin_id) select 'bulk-' || n, 'Bulk ' || n, ${owner}, '{"name": "bulk"}'::jsonb, 'fixture-entity', ${installed.pluginId} from generate_series(1, ${PLUGIN_DATA_IMPACT_LIMIT + 1}) n`,
						),
					);

					expect(yield* Effect.flip(push(upload(manifest(packageId, withoutName))))).toEqual(
						new PluginRequestError({ reason: { code: "data-impact-too-large" } }),
					);
					expect((yield* pluginState(packageId)).pending).toBeUndefined();
				}),
			testTimeout,
		);
	},
);

const failedActivation = new DbError({ message: "Activation failed after its retirements" });

layer(
	retiringPluginServiceLayer(
		uploadsLayer,
		Layer.effect(
			PluginActivationRetirements,
			Effect.gen(function* () {
				const retirements = yield* PluginActivationRetirements;
				return {
					commit: (input) =>
						retirements.commit({
							...input,
							written: Effect.andThen(input.written, Effect.fail(failedActivation)),
						}),
				};
			}),
		).pipe(Layer.provide(PluginActivationRetirementsLive)),
	),
)("private plugin activation whose activation fails after its retirements", (it) => {
	it.effect(
		"keeps every item and the active revision",
		() =>
			Effect.gen(function* () {
				const { before, pending, packageId } = yield* pendingNameRemoval;

				expect(yield* Effect.flip(approve(pending))).toEqual(failedActivation);
				const after = yield* pluginState(packageId);
				expect(after.items).toEqual(before.items);
				expect(after.plugin.activeRevisionId).toBe(before.plugin.activeRevisionId);
				expect(after.pending).toEqual(pending);
			}),
		testTimeout,
	);
});
