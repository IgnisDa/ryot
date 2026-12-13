import { expect } from "bun:test";

import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { PluginConflictError, PluginRequestError } from "@ryot-io/contract/modules/plugins/schemas";
import { PluginPackageId, UserId } from "@ryot-io/contract/schema/brands";
import { fixtureManifest } from "@ryot-io/contract/testing";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { anyOf } from "@ryot-io/testing/matchers";
import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Effect, Layer, Result } from "effect";

import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import { PluginInstallationService } from "../installations/service";
import { privatePluginServiceLayer, recordedUploads } from "../installations/service.test-support";
import { installRevisionPackage, revisionPackage } from "../packages/revision.test-support";
import { PluginPublishers } from "../publishers/service";
import { PluginDraftRepository } from "./repository";
import { PluginDraftService } from "./service";

const { upload, layer: uploadsLayer } = recordedUploads("Tracker");
const text = (value: string) => new TextEncoder().encode(value);

const archive = (packageId: PluginPackageId, version: string): PluginManifest => {
	const fixture = fixtureManifest(packageId);
	return {
		...fixture,
		hooks: [],
		scripts: [],
		entitySchemas: [],
		signalSchemas: [],
		relationshipSchemas: [],
		metadata: { ...fixture.metadata, version },
	};
};

const userNamed = (name: string) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const id = UserId.make(yield* randomUuid);
		yield* session.run((db) =>
			db.insert(tables.user).values({ id, name, email: `${id}@example.test` }),
		);
		return id;
	});

const foreignPackage = Effect.map(randomUuid, (id) => PluginPackageId.make(`alice/${id}`));

const install = (userId: UserId, uploadToken: string) =>
	Effect.flatMap(PluginInstallationService, (service) =>
		service.installPrivatePlugin({ userId, config: {}, uploadToken, approver: true }),
	);

const activeContentHash = (pluginId: string) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db
				.select({ contentHash: tables.pluginRevision.contentHash })
				.from(tables.plugin)
				.innerJoin(
					tables.pluginRevision,
					eq(tables.pluginRevision.id, tables.plugin.activeRevisionId),
				)
				.where(eq(tables.plugin.id, pluginId)),
		),
	).pipe(Effect.map(([revision]) => revision?.contentHash));

const publisherOf = (userId: UserId) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db
				.select({ publisher: tables.user.pluginPublisher })
				.from(tables.user)
				.where(eq(tables.user.id, userId)),
		),
	).pipe(Effect.map(([row]) => row?.publisher));

const setPublisher = (userId: UserId, publisher: string) =>
	Effect.flatMap(PluginPublishers, (publishers) =>
		publishers.set({ userId, publisher, firstParty: true }),
	);

const mismatch = (publisher: string) =>
	new PluginConflictError({ reason: { publisher, code: "publisher-mismatch" } });

layer(PluginDraftService.layer.pipe(Layer.provideMerge(privatePluginServiceLayer(uploadsLayer))))(
	"another publisher's plugin in a workspace",
	(it) => {
		it.effect(
			"installs and updates it from archives, keeps its draft read-only and leaves the publisher free",
			() =>
				Effect.gen(function* () {
					const service = yield* PluginDraftService;
					const installations = yield* PluginInstallationService;
					const workspaces = yield* PluginDraftRepository;
					const bob = yield* userNamed("Bob");
					const actor = { userId: bob, kind: "assistant" } as const;
					const packageId = yield* foreignPackage;

					const installed = yield* install(bob, upload(archive(packageId, "1.0.0")));
					assert(installed.status === "active");
					const { pluginId } = installed;
					const writes = (expectedDraftRevision: number) => [
						service.writeFiles(actor, {
							pluginId,
							expectedDraftRevision,
							files: { "shared/notes.ts": text("export {};\n") },
						}),
						service.editFiles(
							actor,
							{ pluginId, expectedDraftRevision },
							{ request: "unchanged", apply: (tree) => Result.succeed(tree) },
						),
					];
					for (const write of writes(1)) {
						assertExitFails(yield* Effect.exit(write), mismatch("bob"));
					}
					expect(yield* publisherOf(bob)).toBeNull();

					const contentHash = yield* activeContentHash(pluginId);
					assert(contentHash);
					const updated = yield* installations.updatePrivatePlugin({
						contentHash,
						userId: bob,
						approver: true,
						installationId: installed.id,
						uploadToken: upload(archive(packageId, "1.1.0")),
					});
					expect(updated.status).toBe("active");
					expect(yield* workspaces.find({ pluginId, ownerUserId: bob })).toMatchObject({
						origin: "user",
						draftRevision: 2,
					});

					yield* setPublisher(bob, "robert");
					for (const write of writes(2)) {
						assertExitFails(yield* Effect.exit(write), mismatch("robert"));
					}
					expect(
						yield* Effect.flip(
							installations.pushPrivatePlugin({
								userId: bob,
								uploadToken: upload(archive(packageId, "1.2.0")),
							}),
						),
					).toEqual(mismatch("robert"));
					expect(yield* workspaces.find({ pluginId, ownerUserId: bob })).toMatchObject({
						draftRevision: 2,
					});
				}),
			testTimeout,
		);

		it.effect(
			"lets its author edit its draft once they set their publisher to the plugin's",
			() =>
				Effect.gen(function* () {
					const service = yield* PluginDraftService;
					const bob = yield* userNamed("Bob");
					const actor = { userId: bob, kind: "assistant" } as const;
					const packageId = yield* foreignPackage;
					const installed = yield* install(bob, upload(archive(packageId, "1.0.0")));
					assert(installed.status === "active");
					const { pluginId } = installed;

					yield* setPublisher(bob, "alice");
					expect(
						yield* service.writeFiles(actor, {
							pluginId,
							expectedDraftRevision: 1,
							files: { "shared/notes.ts": text("export {};\n") },
						}),
					).toMatchObject({ packageId, draftRevision: 2 });
					expect(
						yield* service.editFiles(
							actor,
							{ pluginId, expectedDraftRevision: 2 },
							{ request: "unchanged", apply: (tree) => Result.succeed(tree) },
						),
					).toMatchObject({ packageId, draftRevision: 3 });
					expect(yield* publisherOf(bob)).toBe("alice");
				}),
			testTimeout,
		);

		it.effect(
			"keeps its draft read-only while the user's own plugins hold another publisher",
			() =>
				Effect.gen(function* () {
					const service = yield* PluginDraftService;
					const bob = yield* userNamed("Bob");
					const actor = { userId: bob, kind: "assistant" } as const;
					const own = yield* service.create(actor, {
						slug: "notes",
						tree: { "shared/notes.ts": text("export {};\n") },
					});
					expect(own.packageId).toBe(PluginPackageId.make("bob/notes"));
					const packageId = yield* foreignPackage;
					const installed = yield* install(bob, upload(archive(packageId, "1.0.0")));
					assert(installed.status === "active");

					expect(yield* Effect.flip(setPublisher(bob, "alice"))).toEqual(
						new PluginConflictError({ reason: { code: "publisher-locked" } }),
					);
					assertExitFails(
						yield* Effect.exit(
							service.writeFiles(actor, {
								expectedDraftRevision: 1,
								pluginId: installed.pluginId,
								files: { "shared/notes.ts": text("export {};\n") },
							}),
						),
						mismatch("bob"),
					);
					expect(yield* publisherOf(bob)).toBe("bob");
				}),
			testTimeout,
		);

		it.effect(
			"quarantines it when a system plugin claims its package ID and refuses archives under that ID",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const installations = yield* PluginInstallationService;
					const bob = yield* userNamed("Bob");
					const carol = yield* userNamed("Carol");
					const packageId = yield* foreignPackage;
					const installed = yield* install(bob, upload(archive(packageId, "1.0.0")));
					assert(installed.status === "active");

					yield* installRevisionPackage(revisionPackage("claimed", "v1", undefined, packageId));
					yield* installations.reconcileSystemInstallations();

					const [quarantined] = yield* session.run((db) =>
						db
							.select({
								status: tables.plugin.status,
								health: tables.pluginInstallation.health,
								activeRevisionId: tables.plugin.activeRevisionId,
								incompatibilityReason: tables.pluginInstallation.incompatibilityReason,
							})
							.from(tables.pluginInstallation)
							.innerJoin(tables.plugin, eq(tables.plugin.id, tables.pluginInstallation.pluginId))
							.where(eq(tables.pluginInstallation.id, installed.id)),
					);
					expect(quarantined).toEqual<unknown>({
						status: "active",
						health: "incompatible",
						activeRevisionId: anyOf(String),
						incompatibilityReason: "package-identity-conflict",
					});

					expect(yield* Effect.flip(install(carol, upload(archive(packageId, "1.0.0"))))).toEqual(
						new PluginRequestError({ reason: { packageId, code: "reserved-system-identity" } }),
					);
				}),
			testTimeout,
		);
	},
);
