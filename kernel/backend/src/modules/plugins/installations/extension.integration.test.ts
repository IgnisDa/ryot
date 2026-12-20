import { expect } from "bun:test";

import { ChangeSet, type ChangeSetEntity } from "@ryot-io/contract/modules/changes/change-set";
import type {
	PluginClientEntry,
	PluginManifest,
	PluginOperation,
} from "@ryot-io/contract/modules/plugins/manifest";
import {
	type PluginActivationApproval,
	PluginConflictError,
	PluginRequestError,
} from "@ryot-io/contract/modules/plugins/schemas";
import { PluginId, type PluginPackageId, SandboxScriptId } from "@ryot-io/contract/schema/brands";
import {
	emptySandboxExecutionMetadata,
	fixtureManifest,
	testPluginPackageId,
} from "@ryot-io/contract/testing";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { and, asc, eq } from "drizzle-orm";
import { Effect, Schema } from "effect";

import { commitScriptChanges } from "#modules/changes/change-sets.test-support";
import { AccountAdmission } from "#modules/mutations/account-admission";
import { command, userId as owner } from "#modules/relationships/lifecycle.test-support";
import { ScriptExecutionPrincipal } from "#modules/scripts/authorization/principal";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import { revisionCompiledScripts } from "../packages/revision.test-support";
import { fixtureClientArtifact } from "../source.test-support";
import { PluginInstallationService } from "./service";
import { privatePluginChangeSetsLayer, recordedUploads } from "./service.test-support";

const { upload, layer: uploadsLayer } = recordedUploads("Shelf");

const [fixtureEntity] = fixtureManifest().entitySchemas;
assert(fixtureEntity);

const entityType = (slug: string) => ({ ...fixtureEntity, slug, name: { key: `test.${slug}` } });

const component = (entry: string) =>
	({ entry, kind: "component", automaticEntityPresentations: false }) as const;

const operation = (slug: string): PluginOperation => ({
	slug,
	auth: "user",
	title: "Save",
	scriptSlug: slug,
	demoAccess: "allowed",
	input: { type: "object" },
	output: { type: "object" },
	description: "Save an item",
	hints: { idempotent: false, destructive: false },
});

/** A plugin with its own item type, written by its `slug` operation, and a client. */
const plugin = (
	packageId: PluginPackageId,
	slug: string,
	entitySchemas: PluginManifest["entitySchemas"],
	client: PluginClientEntry,
): PluginManifest => ({
	...fixtureManifest(packageId),
	client,
	hooks: [],
	entitySchemas,
	signalSchemas: [],
	relationshipSchemas: [],
	operations: [operation(slug)],
	scripts: [
		{
			...emptySandboxExecutionMetadata,
			slug,
			name: slug,
			kind: "operation",
			entry: `backend/${slug}.sandbox.ts`,
		},
	],
});

/** The dependency: books written by its `add` operation, shown by its exported `card`. */
const shelf = (packageId: PluginPackageId) =>
	plugin(packageId, "add", [entityType("book")], {
		homeView: null,
		exports: { card: component("client/card.tsx") },
	});

const versioned = (manifest: PluginManifest, version: string): PluginManifest => ({
	...manifest,
	metadata: { ...manifest.metadata, version },
});

/**
 * The extension: notes written by its `jot` operation and, once it depends on `dependency`, a query
 * browsing the dependency's books.
 */
const notes = (packageId: PluginPackageId, dependency?: PluginPackageId): PluginManifest => {
	const manifest = plugin(packageId, "jot", [entityType("note")], {
		homeView: null,
		exports: { panel: component("client/panel.tsx") },
	});
	if (dependency === undefined) {
		return manifest;
	}
	const shelfOwner = { scope: "user", kind: "package", packageId: dependency } as const;
	return {
		...versioned(manifest, "1.1.0"),
		dependencies: { shelf: { scope: "user", packageId: dependency } },
		queries: {
			books: {
				kind: "document",
				title: "Shelf books",
				description: "Books on the shelf",
				document: {
					controls: {
						filter: {
							alias: "book",
							kind: "browse",
							schemas: [{ slug: "book", owner: shelfOwner }],
						},
					},
					queries: {
						books: {
							where: { type: "filter" },
							from: { alias: "book", table: "entity" },
							output: {
								orderBy: [],
								type: "rows",
								pagination: { limit: 1 },
								fields: [{ key: "id", expr: { field: "id", type: "column", tableAlias: "book" } }],
							},
						},
					},
				},
			},
		},
	};
};

/** Uploads a manifest built with its scripts and a client whose code imports `imported` exports. */
const uploadBuilt = (manifest: PluginManifest, imported: ReadonlyArray<PluginPackageId> = []) =>
	upload(manifest, {
		compiledScripts: revisionCompiledScripts(manifest, "v1"),
		...(manifest.client === undefined
			? {}
			: {
					compiledClient: fixtureClientArtifact(
						manifest.metadata.packageId,
						manifest.client,
						imported.map((packageId) => ({
							exportName: "card",
							reference: { packageId, scope: "user" },
						})),
					),
				}),
	});

const activeRevision = (pluginId: string) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db
				.select({ id: tables.pluginRevision.id, contentHash: tables.pluginRevision.contentHash })
				.from(tables.plugin)
				.innerJoin(
					tables.pluginRevision,
					eq(tables.pluginRevision.id, tables.plugin.activeRevisionId),
				)
				.where(eq(tables.plugin.id, pluginId)),
		),
	).pipe(
		Effect.map(([revision]) => {
			assert(revision);
			return revision;
		}),
	);

/**
 * Installs from the Ryot app, approving the review its inspection showed, into a ready installation,
 * as its installation lifecycle, which no job runs here, would leave it.
 */
const installReviewed = (token: string) =>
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
		yield* Effect.flatMap(DatabaseSession, (session) =>
			session.run((db) =>
				db
					.update(tables.pluginInstallation)
					.set({ health: "ready", isInitialized: true })
					.where(eq(tables.pluginInstallation.id, installed.id)),
			),
		);
		return installed;
	});

/** Updates the installation from the Ryot app over its active revision, approving `approved`. */
const update = (
	installed: { readonly id: string; readonly pluginId: string },
	uploadToken: string,
	approver = true,
	approved?: PluginActivationApproval,
) =>
	Effect.gen(function* () {
		const { contentHash } = yield* activeRevision(installed.pluginId);
		return yield* (yield* PluginInstallationService).updatePrivatePlugin({
			approved,
			approver,
			uploadToken,
			contentHash,
			userId: owner,
			installationId: installed.id,
		});
	});

/**
 * Commits an item named `name` of `entitySchemaSlug` as the plugin's `scriptSlug` operation writes
 * it, creating it unless `target` names one to update.
 */
const writeAs = (
	pluginId: string,
	scriptSlug: string,
	entitySchemaSlug: string,
	name: string,
	target: (typeof ChangeSetEntity.Encoded)["target"] = { kind: "create" },
) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const revision = yield* activeRevision(pluginId);
		const [script] = yield* session.run((db) =>
			db
				.select({ id: tables.sandboxScript.id })
				.from(tables.sandboxScript)
				.where(
					and(
						eq(tables.sandboxScript.slug, scriptSlug),
						eq(tables.sandboxScript.pluginRevisionId, revision.id),
					),
				),
		);
		assert(script);
		const subject = { userId: owner, type: "user" as const };
		const pin = yield* (yield* SandboxRepository.make).getScriptPin(
			SandboxScriptId.make(script.id),
			undefined,
			subject,
		);
		assert(pin?.pluginRevision);
		const principal = yield* Schema.decodeEffect(ScriptExecutionPrincipal)({ ...pin, subject });
		const changes = yield* Schema.decodeEffect(ChangeSet)({
			entity: { name, target, properties: {}, entitySchemaSlug },
		});
		return yield* commitScriptChanges(changes, {
			...command(yield* randomUuid),
			writeContext: principal,
			accountUserId: yield* (yield* AccountAdmission.make).currentAccount(owner),
		});
	});

/** The names of the items each plugin owns. */
const storedItems = (pluginIds: ReadonlyArray<string>) =>
	Effect.flatMap(DatabaseSession, (session) =>
		Effect.forEach(pluginIds, (pluginId) =>
			session
				.run((db) =>
					db
						.select({ name: tables.entity.name })
						.from(tables.entity)
						.where(eq(tables.entity.entitySchemaPluginId, pluginId))
						.orderBy(asc(tables.entity.name)),
				)
				.pipe(Effect.map((rows) => rows.map(({ name }) => name))),
		),
	);

const booksUnavailable = new PluginRequestError({
	reason: {
		code: "validation-failed",
		diagnostics: [
			{
				phase: "validate",
				severity: "error",
				code: "plugin-validation-error",
				message: "Browse schema 'book' is unavailable or duplicated",
			},
		],
	},
});

layer(privatePluginChangeSetsLayer(uploadsLayer))(
	"a plugin that extends another by depending on it",
	(it) => {
		it.effect(
			"keeps both plugins' items through the dependency's updates and refuses the extension's own writes of the dependency's items",
			() =>
				Effect.gen(function* () {
					const shelfId = testPluginPackageId();
					const notesId = testPluginPackageId();
					const dependency = yield* installReviewed(uploadBuilt(shelf(shelfId)));
					const extension = yield* installReviewed(uploadBuilt(notes(notesId)));

					yield* writeAs(dependency.pluginId, "add", "book", "Dune");
					yield* writeAs(extension.pluginId, "jot", "note", "Reread Dune");
					expect(
						yield* Effect.flip(writeAs(extension.pluginId, "jot", "book", "Emma")),
					).toMatchObject({
						part: "schemas",
						_tag: "ChangeSetRejected",
						message: "Schema book is not declared by the writing plugin revision",
					});
					const [dune] = yield* Effect.flatMap(DatabaseSession, (session) =>
						session.run((db) =>
							db
								.select({ id: tables.entity.id, updatedAt: tables.entity.updatedAt })
								.from(tables.entity)
								.where(eq(tables.entity.entitySchemaPluginId, dependency.pluginId)),
						),
					);
					assert(dune);
					expect(
						yield* Effect.flip(
							writeAs(extension.pluginId, "jot", "note", "Dune, annotated", {
								kind: "update",
								entityId: dune.id,
								expected: { name: "Dune", properties: {}, updatedAt: dune.updatedAt.toISOString() },
							}),
						),
					).toMatchObject({
						part: "entity",
						_tag: "ChangeSetRejected",
						message: `${dune.id} belongs to another plugin`,
					});

					const reference = { scope: "user", packageId: shelfId } as const;
					const extended = uploadBuilt(notes(notesId, shelfId), [shelfId]);
					const { review } = yield* (yield* PluginInstallationService).inspectPrivatePlugin({
						userId: owner,
						uploadToken: extended,
						installationId: extension.id,
					});
					expect(review.changes).toEqual([
						{ reference, kind: "plugin-dependency" },
						{ reference, kind: "plugin-export" },
					]);
					expect(
						(yield* update(extension, extended, true, { changes: review.changes })).status,
					).toBe("active");
					const items = [["Dune"], ["Reread Dune"]];
					const pluginIds = [dependency.pluginId, extension.pluginId];
					expect(yield* storedItems(pluginIds)).toEqual(items);
					const extensionRevision = yield* activeRevision(extension.pluginId);

					const [book] = shelf(shelfId).entitySchemas;
					assert(book);
					const rated = {
						...book,
						propertiesSchema: {
							fields: {
								...book.propertiesSchema.fields,
								rating: { type: "number", description: "Rating", label: { key: "test.rating" } },
							},
						},
					} satisfies PluginManifest["entitySchemas"][number];
					const additive = versioned({ ...shelf(shelfId), entitySchemas: [rated] }, "1.1.0");
					expect((yield* update(dependency, uploadBuilt(additive))).status).toBe("active");
					expect(yield* storedItems(pluginIds)).toEqual(items);
					expect(yield* activeRevision(extension.pluginId)).toEqual(extensionRevision);

					const withoutCard = versioned(
						{
							...additive,
							client: { homeView: null, exports: { badge: component("client/badge.tsx") } },
						},
						"1.2.0",
					);
					assertExitFails(
						yield* Effect.exit(update(dependency, uploadBuilt(withoutCard))),
						new PluginConflictError({
							reason: {
								declarations: ["client-export:card"],
								code: "referenced-definition-incompatible",
								pluginId: PluginId.make(dependency.pluginId),
							},
						}),
					);
					const withoutBooks = versioned(
						{ ...additive, entitySchemas: [entityType("magazine")] },
						"1.2.0",
					);
					assertExitFails(
						yield* Effect.exit(update(dependency, uploadBuilt(withoutBooks))),
						booksUnavailable,
					);
					const withoutAdd = versioned({ ...additive, operations: [] }, "1.2.0");
					assertExitFails(
						yield* Effect.exit(update(dependency, uploadBuilt(withoutAdd))),
						new PluginConflictError({
							reason: {
								declarations: ["operation:add"],
								code: "referenced-definition-incompatible",
								pluginId: PluginId.make(dependency.pluginId),
							},
						}),
					);
					expect(yield* storedItems(pluginIds)).toEqual(items);
				}),
			testTimeout,
		);

		it.effect(
			"refuses to approve removing a client export that an extension began importing",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const shelfId = testPluginPackageId();
					const dependency = yield* installReviewed(uploadBuilt(shelf(shelfId)));
					const before = yield* activeRevision(dependency.pluginId);
					const removing = versioned(
						{
							...shelf(shelfId),
							httpOrigins: ["https://api.example.test"],
							client: { homeView: null, exports: { badge: component("client/badge.tsx") } },
						},
						"1.1.0",
					);
					expect((yield* update(dependency, uploadBuilt(removing), false)).status).toBe("pending");
					yield* installReviewed(uploadBuilt(notes(testPluginPackageId(), shelfId), [shelfId]));

					const [pending] = yield* session.run((db) =>
						db
							.select()
							.from(tables.pluginPendingActivation)
							.where(eq(tables.pluginPendingActivation.pluginId, dependency.pluginId)),
					);
					assert(pending);
					assertExitFails(
						yield* Effect.exit(
							(yield* PluginInstallationService).approvePendingActivation({
								userId: owner,
								firstParty: true,
								pendingActivationId: pending.id,
								reviewRevision: pending.reviewRevision,
							}),
						),
						new PluginConflictError({
							reason: {
								declarations: ["client-export:card"],
								code: "referenced-definition-incompatible",
								pluginId: PluginId.make(dependency.pluginId),
							},
						}),
					);
					expect(yield* activeRevision(dependency.pluginId)).toEqual(before);
				}),
			testTimeout,
		);
	},
);
