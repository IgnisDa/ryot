import { expect } from "bun:test";

import { PLUGIN_ACTIVATION_REVIEW_LIMITS } from "@ryot-io/contract/modules/plugins/authority";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import {
	PluginApprovalRequired,
	PluginConflictError,
	PluginNotFoundError,
	PluginRequestError,
} from "@ryot-io/contract/modules/plugins/schemas";
import { PluginId, PluginPackageId, UserId } from "@ryot-io/contract/schema/brands";
import { fixtureManifest, testPluginPackageId } from "@ryot-io/contract/testing";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { assert } from "@ryot-io/testing/assert";
import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq, like } from "drizzle-orm";
import { Effect } from "effect";

import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import { PluginInstallationService } from "./service";
import { privatePluginServiceLayer, recordedUploads } from "./service.test-support";

const owner = UserId.make("owner");
const reached = "https://api.example.test";
const added = "https://feeds.example.test";
const { upload, layer: uploadsLayer } = recordedUploads("Whiskey Shelf");

const manifest = (
	packageId: PluginManifest["metadata"]["packageId"],
	overrides: Partial<PluginManifest> = {},
): PluginManifest => ({
	...fixtureManifest(packageId),
	hooks: [],
	scripts: [],
	entitySchemas: [],
	signalSchemas: [],
	relationshipSchemas: [],
	...overrides,
});

const pluginState = (packageId: PluginManifest["metadata"]["packageId"]) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const [plugin] = yield* session.run((db) =>
			db.select().from(tables.plugin).where(eq(tables.plugin.packageId, packageId)),
		);
		assert(plugin);
		const revisions = yield* session.run((db) =>
			db
				.select({ id: tables.pluginRevision.id, contentHash: tables.pluginRevision.contentHash })
				.from(tables.pluginRevision)
				.where(eq(tables.pluginRevision.pluginId, plugin.id)),
		);
		const [pending] = yield* session.run((db) =>
			db
				.select()
				.from(tables.pluginPendingActivation)
				.where(eq(tables.pluginPendingActivation.pluginId, plugin.id)),
		);
		const installations = yield* session.run((db) =>
			db
				.select({ id: tables.pluginInstallation.id })
				.from(tables.pluginInstallation)
				.where(eq(tables.pluginInstallation.pluginId, plugin.id)),
		);
		const hashOf = (revisionId: null | string | undefined) =>
			revisions.find(({ id }) => id === revisionId)?.contentHash;
		return {
			plugin,
			pending,
			installations,
			pendingHash: hashOf(pending?.revisionId),
			activeHash: hashOf(plugin.activeRevisionId),
		};
	});

/** The notifications admitted under `sourceKey` or any key that extends it. */
const notificationsFor = (sourceKey: string) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db
				.select({ request: tables.notification.request })
				.from(tables.notification)
				.where(like(tables.notification.sourceKey, `${sourceKey}%`)),
		),
	);

/** Installs from the Ryot app, approving the review its inspection showed. */
const installApproved = (token: string) =>
	Effect.gen(function* () {
		const service = yield* PluginInstallationService;
		const { review } = yield* service.inspectPrivatePlugin({ userId: owner, uploadToken: token });
		return yield* service.installPrivatePlugin({
			config: {},
			userId: owner,
			approver: true,
			uploadToken: token,
			approved: { impact: review.impact, changes: review.changes },
		});
	});

const push = (token: string) =>
	Effect.flatMap(PluginInstallationService, (service) =>
		service.pushPrivatePlugin({ userId: owner, uploadToken: token }),
	);

/** Pushes a revision that waits for approval, returning its pending activation. */
const pushPending = (packageId: PluginManifest["metadata"]["packageId"], token: string) =>
	Effect.gen(function* () {
		const pushed = yield* push(token);
		expect(pushed.status).toBe("pending");
		const { pending } = yield* pluginState(packageId);
		assert(pending);
		return { ...pending, contentHash: pushed.contentHash };
	});

const decision = (
	pending: { readonly id: string; readonly reviewRevision: number },
	firstParty: boolean,
) => ({
	firstParty,
	userId: owner,
	pendingActivationId: pending.id,
	reviewRevision: pending.reviewRevision,
});

const approve = (pending: Parameters<typeof decision>[0], firstParty = true) =>
	Effect.flatMap(PluginInstallationService, (service) =>
		service.approvePendingActivation(decision(pending, firstParty)),
	);

const decline = (pending: Parameters<typeof decision>[0], firstParty = true) =>
	Effect.flatMap(PluginInstallationService, (service) =>
		service.declinePendingActivation(decision(pending, firstParty)),
	);

const stale = new PluginConflictError({ reason: { code: "activation-review-stale" } });
const approvalRequired = new PluginApprovalRequired({
	reason: { code: "approval-in-ryot-required" },
});

layer(privatePluginServiceLayer(uploadsLayer))("private plugin activation routing", (it) => {
	it.effect(
		"activates a change that grows no authority from an unattended push",
		() =>
			Effect.gen(function* () {
				const packageId = testPluginPackageId();
				const installed = yield* installApproved(
					upload(manifest(packageId, { httpOrigins: [reached] })),
				);
				expect(installed.status).toBe("active");
				const pushed = yield* push(
					upload(
						manifest(packageId, {
							httpOrigins: [reached],
							metadata: { ...manifest(packageId).metadata, version: "1.1.0" },
						}),
					),
				);
				assert(pushed.status === "active");
				const state = yield* pluginState(packageId);
				expect(state.activeHash).toBe(pushed.contentHash);
				expect(state.pending).toBeUndefined();
			}),
		testTimeout,
	);

	it.effect(
		"leaves a push that reaches a new site pending and notifies once, superseded silently by a newer one and cleared by one that needs no approval",
		() =>
			Effect.gen(function* () {
				const packageId = testPluginPackageId();
				yield* installApproved(upload(manifest(packageId, { httpOrigins: [reached] })));
				const before = yield* pluginState(packageId);

				const pushed = yield* push(upload(manifest(packageId, { httpOrigins: [reached, added] })));
				expect(pushed).toEqual({
					status: "pending",
					contentHash: pushed.contentHash,
					pluginId: PluginId.make(before.plugin.id),
				});
				const pending = yield* pluginState(packageId);
				expect(pending.activeHash).toBe(before.activeHash);
				expect(pending.plugin.status).toBe("active");
				expect(pending.pendingHash).toBe(pushed.contentHash);
				expect(pending.pending).toMatchObject({
					source: "push",
					reviewRevision: 0,
					ownerUserId: owner,
					baseRevisionId: before.plugin.activeRevisionId,
				});
				expect(pending.pending?.review.changes).toEqual([{ kind: "site", origin: added }]);
				assert(pending.pending);
				const notice = {
					request: {
						kind: "message" as const,
						message: kernelMessage("notification.plugin-activation-pending", {
							plugin: "Whiskey Shelf",
						}),
					},
				};
				const noticeKey = `plugin-activation:${pending.pending.id}`;
				expect(yield* notificationsFor(noticeKey)).toEqual([notice]);

				const newer = yield* push(
					upload(manifest(packageId, { httpOrigins: [reached, "https://images.example.test"] })),
				);
				const superseded = yield* pluginState(packageId);
				expect(newer.status).toBe("pending");
				expect(superseded.activeHash).toBe(before.activeHash);
				expect(superseded.pendingHash).toBe(newer.contentHash);
				expect(superseded.pending).toMatchObject({ reviewRevision: 1, id: pending.pending.id });
				expect(yield* notificationsFor(noticeKey)).toEqual([notice]);

				const unchanged = yield* push(
					upload(
						manifest(packageId, {
							httpOrigins: [reached],
							metadata: { ...manifest(packageId).metadata, version: "1.2.0" },
						}),
					),
				);
				const cleared = yield* pluginState(packageId);
				expect(unchanged.status).toBe("active");
				expect(cleared.activeHash).toBe(unchanged.contentHash);
				expect(cleared.pending).toBeUndefined();
			}),
		testTimeout,
	);

	it.effect(
		"refuses an approval from the Ryot app that no longer covers the review, and configuration from any other caller",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const packageId = testPluginPackageId();
				const installed = yield* installApproved(
					upload(manifest(packageId, { httpOrigins: [reached] })),
				);
				assert(installed.status === "active");
				const before = yield* pluginState(packageId);
				const { activeHash } = before;
				assert(activeHash);
				const grown = manifest(packageId, { httpOrigins: [reached, added] });
				const update = (input: {
					readonly approver: boolean;
					readonly config?: Record<string, string>;
				}) =>
					Effect.flip(
						service.updatePrivatePlugin({
							...input,
							userId: owner,
							contentHash: activeHash,
							uploadToken: upload(grown),
							installationId: installed.id,
							approved: { impact: [], changes: [] },
						}),
					);
				expect(yield* update({ approver: true })).toEqual(
					new PluginConflictError({ reason: { code: "activation-review-stale" } }),
				);
				expect(yield* update({ config: {}, approver: false })).toEqual(
					new PluginApprovalRequired({ reason: { code: "approval-in-ryot-required" } }),
				);
				const after = yield* pluginState(packageId);
				expect(after.activeHash).toBe(before.activeHash);
				expect(after.pending).toBeUndefined();
				expect(after.plugin.activeRevisionId).toBe(before.plugin.activeRevisionId);
			}),
		testTimeout,
	);

	it.effect(
		"keeps a first install pushed with authority pending and without an installation",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const packageId = testPluginPackageId();
				const pushed = yield* push(upload(manifest(packageId, { httpOrigins: [reached] })));
				const state = yield* pluginState(packageId);
				expect(pushed).toEqual({
					status: "pending",
					contentHash: pushed.contentHash,
					pluginId: PluginId.make(state.plugin.id),
				});
				expect(state.plugin).toMatchObject({ status: "pending", activeRevisionId: null });
				expect(state.installations).toEqual([]);
				expect(state.pendingHash).toBe(pushed.contentHash);
				expect(state.pending).toMatchObject({ source: "push", baseRevisionId: null });

				const installed = yield* service.installPrivatePlugin({
					config: {},
					userId: owner,
					approver: false,
					uploadToken: upload(manifest(packageId, { httpOrigins: [reached, added] })),
				});
				const superseded = yield* pluginState(packageId);
				expect(installed).toEqual({ status: "pending", pluginId: PluginId.make(state.plugin.id) });
				expect(superseded.installations).toEqual([]);
				expect(superseded.pending).toMatchObject({ source: "install", reviewRevision: 1 });
			}),
		testTimeout,
	);

	it.effect(
		"activates a pending update approved in Ryot for the review it showed",
		() =>
			Effect.gen(function* () {
				const packageId = testPluginPackageId();
				const installed = yield* installApproved(
					upload(manifest(packageId, { httpOrigins: [reached] })),
				);
				assert(installed.status === "active");
				const pending = yield* pushPending(
					packageId,
					upload(manifest(packageId, { httpOrigins: [reached, added] })),
				);

				expect(yield* Effect.flip(approve(pending, false))).toEqual(approvalRequired);
				expect(
					yield* Effect.flip(approve({ ...pending, reviewRevision: pending.reviewRevision + 1 })),
				).toEqual(stale);
				expect((yield* pluginState(packageId)).pendingHash).toBe(pending.contentHash);

				expect(yield* approve(pending)).toEqual({ id: installed.id, pluginId: installed.pluginId });
				const approved = yield* pluginState(packageId);
				expect(approved.activeHash).toBe(pending.contentHash);
				expect(approved.pending).toBeUndefined();
				expect(approved.installations).toEqual([{ id: installed.id }]);
				expect(yield* Effect.flip(approve(pending))).toEqual(
					new PluginNotFoundError({ reason: { code: "pending-activation-not-found" } }),
				);
			}),
		testTimeout,
	);

	it.effect(
		"refuses to approve a pending activation once the plugin's active revision moved, and still declines it",
		() =>
			Effect.gen(function* () {
				const packageId = testPluginPackageId();
				yield* installApproved(upload(manifest(packageId, { httpOrigins: [reached] })));
				const first = yield* pluginState(packageId);
				yield* push(
					upload(
						manifest(packageId, {
							httpOrigins: [reached],
							metadata: { ...manifest(packageId).metadata, version: "1.1.0" },
						}),
					),
				);
				const pending = yield* pushPending(
					packageId,
					upload(manifest(packageId, { httpOrigins: [reached, added] })),
				);
				const session = yield* DatabaseSession;
				yield* session.run((db) =>
					db
						.update(tables.plugin)
						.set({ activeRevisionId: first.plugin.activeRevisionId })
						.where(eq(tables.plugin.id, first.plugin.id)),
				);

				expect(yield* Effect.flip(approve(pending))).toEqual(stale);
				const after = yield* pluginState(packageId);
				expect(after.activeHash).toBe(first.activeHash);
				expect(after.pendingHash).toBe(pending.contentHash);

				yield* decline(pending);
				const declined = yield* pluginState(packageId);
				expect(declined.pending).toBeUndefined();
				expect(declined.activeHash).toBe(first.activeHash);
			}),
		testTimeout,
	);

	it.effect(
		"installs a plugin that was only pending when its activation is approved",
		() =>
			Effect.gen(function* () {
				const packageId = testPluginPackageId();
				const pending = yield* pushPending(
					packageId,
					upload(manifest(packageId, { httpOrigins: [reached] })),
				);

				const approved = yield* approve(pending);
				const state = yield* pluginState(packageId);
				expect(approved).toEqual({ id: approved.id, pluginId: PluginId.make(state.plugin.id) });
				expect(state.plugin.status).toBe("active");
				expect(state.activeHash).toBe(pending.contentHash);
				expect(state.pending).toBeUndefined();
				expect(state.installations).toEqual([{ id: approved.id }]);
			}),
		testTimeout,
	);

	it.effect(
		"keeps running the active revision when a pending update is declined",
		() =>
			Effect.gen(function* () {
				const packageId = testPluginPackageId();
				yield* installApproved(upload(manifest(packageId, { httpOrigins: [reached] })));
				const before = yield* pluginState(packageId);
				const pending = yield* pushPending(
					packageId,
					upload(manifest(packageId, { httpOrigins: [reached, added] })),
				);

				expect(yield* Effect.flip(decline(pending, false))).toEqual(approvalRequired);
				expect(
					yield* Effect.flip(decline({ ...pending, reviewRevision: pending.reviewRevision + 1 })),
				).toEqual(stale);
				yield* decline(pending);
				const declined = yield* pluginState(packageId);
				expect(declined.pending).toBeUndefined();
				expect(declined.plugin.status).toBe("active");
				expect(declined.activeHash).toBe(before.activeHash);
				expect(declined.installations).toEqual(before.installations);
			}),
		testTimeout,
	);

	it.effect(
		"refuses to approve a pending activation whose dependency since removed a type it browses",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const libraryId = testPluginPackageId();
				const library = manifest(libraryId, {
					entitySchemas: fixtureManifest(libraryId).entitySchemas,
				});
				const installed = yield* installApproved(upload(library));
				assert(installed.status === "active");
				yield* session.run((db) =>
					db
						.update(tables.pluginInstallation)
						.set({ health: "ready" })
						.where(eq(tables.pluginInstallation.id, installed.id)),
				);
				const browsed = { scope: "user", kind: "package", packageId: libraryId } as const;
				const packageId = testPluginPackageId();
				const browsing = manifest(packageId, {
					httpOrigins: [reached],
					dependencies: { library: { scope: "user", packageId: libraryId } },
					queries: {
						items: {
							kind: "document",
							title: "Library items",
							description: "Library items",
							document: {
								controls: {
									filter: {
										alias: "item",
										kind: "browse",
										schemas: [{ owner: browsed, slug: "fixture-entity" }],
									},
								},
								queries: {
									items: {
										where: { type: "filter" },
										from: { alias: "item", table: "entity" },
										output: {
											orderBy: [],
											type: "rows",
											pagination: { limit: 1 },
											fields: [
												{ key: "id", expr: { field: "id", type: "column", tableAlias: "item" } },
											],
										},
									},
								},
							},
						},
					},
				});
				const pending = yield* pushPending(packageId, upload(browsing));

				const removed = yield* push(
					upload({
						...library,
						entitySchemas: [],
						metadata: { ...library.metadata, version: "1.1.0" },
					}),
				);
				expect(removed.status).toBe("active");
				const invalid = { _tag: "PluginRequestError", reason: { code: "validation-failed" } };
				expect(yield* Effect.flip(approve(pending))).toMatchObject(invalid);
				expect(yield* Effect.flip(push(upload(browsing)))).toMatchObject(invalid);
				expect((yield* pluginState(packageId)).plugin.status).toBe("pending");
			}),
		testTimeout,
	);

	it.effect(
		"refuses an activation whose dependencies would form a cycle",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const markReady = (id: string) =>
					session.run((db) =>
						db
							.update(tables.pluginInstallation)
							.set({ health: "ready" })
							.where(eq(tables.pluginInstallation.id, id)),
					);
				const libraryId = testPluginPackageId();
				const library = manifest(libraryId);
				const installedLibrary = yield* installApproved(upload(library));
				assert(installedLibrary.status === "active");
				yield* markReady(installedLibrary.id);
				const shelfId = testPluginPackageId();
				const shelf = yield* installApproved(
					upload(
						manifest(shelfId, {
							dependencies: { library: { scope: "user", packageId: libraryId } },
						}),
					),
				);
				assert(shelf.status === "active");
				yield* markReady(shelf.id);

				const cyclic = {
					...library,
					metadata: { ...library.metadata, version: "1.1.0" },
					dependencies: { shelf: { packageId: shelfId, scope: "user" as const } },
				};
				expect(yield* Effect.flip(push(upload(cyclic)))).toMatchObject({
					_tag: "PluginRequestError",
					reason: {
						code: "validation-failed",
						diagnostics: [
							{
								message: `Dependencies form a cycle: user/${libraryId} -> user/${shelfId} -> user/${libraryId}`,
							},
						],
					},
				});
				expect((yield* pluginState(libraryId)).plugin.status).toBe("active");
			}),
		testTimeout,
	);

	it.effect(
		"refuses a candidate with more changes than a review can show",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginInstallationService;
				const packageId = testPluginPackageId();
				const httpOrigins = Array.from(
					{ length: PLUGIN_ACTIVATION_REVIEW_LIMITS.changes + 1 },
					(_, index) => `https://site-${index}.example.test`,
				);
				const token = upload(manifest(packageId, { httpOrigins }));

				expect(
					yield* Effect.flip(service.inspectPrivatePlugin({ userId: owner, uploadToken: token })),
				).toEqual(new PluginRequestError({ reason: { code: "activation-review-too-large" } }));
				expect(yield* Effect.flip(push(token))).toEqual(
					new PluginRequestError({ reason: { code: "activation-review-too-large" } }),
				);
			}),
		testTimeout,
	);

	it.effect(
		"keeps a plugin that was only pending with its pushed draft when its activation is declined",
		() =>
			Effect.gen(function* () {
				const packageId = testPluginPackageId();
				const pending = yield* pushPending(
					packageId,
					upload(manifest(packageId, { httpOrigins: [reached] })),
				);

				yield* decline(pending);
				const declined = yield* pluginState(packageId);
				expect(declined.pending).toBeUndefined();
				expect(declined.installations).toEqual([]);
				expect(declined.plugin).toMatchObject({ status: "pending", activeRevisionId: null });
			}),
		testTimeout,
	);

	it.effect(
		"turns off a plugin without a workspace that was only pending when its activation is declined",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const packageId = testPluginPackageId();
				const pending = yield* pushPending(
					packageId,
					upload(manifest(packageId, { httpOrigins: [reached] })),
				);
				yield* session.run((db) =>
					db
						.delete(tables.pluginWorkspace)
						.where(eq(tables.pluginWorkspace.pluginId, pending.pluginId)),
				);

				yield* decline(pending);
				const declined = yield* pluginState(packageId);
				expect(declined.pending).toBeUndefined();
				expect(declined.plugin).toMatchObject({ status: "inactive", activeRevisionId: null });
			}),
		testTimeout,
	);

	it.effect(
		"refuses a push of another publisher than the one the first push adopted",
		() =>
			Effect.gen(function* () {
				const adopted = yield* push(upload(manifest(testPluginPackageId())));
				expect(adopted.status).toBe("active");
				const other = PluginPackageId.make(`other/${yield* randomUuid}`);
				expect(yield* Effect.flip(push(upload(manifest(other))))).toEqual(
					new PluginConflictError({ reason: { publisher: "test", code: "publisher-mismatch" } }),
				);
				const session = yield* DatabaseSession;
				expect(
					yield* session.run((db) =>
						db.select().from(tables.plugin).where(eq(tables.plugin.packageId, other)),
					),
				).toEqual([]);
			}),
		testTimeout,
	);
});
