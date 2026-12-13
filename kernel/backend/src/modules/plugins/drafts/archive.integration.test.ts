import { expect } from "bun:test";

import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { PluginConflictError } from "@ryot-io/contract/modules/plugins/schemas";
import { PluginId, type PluginPackageId, UserId } from "@ryot-io/contract/schema/brands";
import { fixtureManifest, testPluginPackageId } from "@ryot-io/contract/testing";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import { PluginInstallationService } from "../installations/service";
import { privatePluginServiceLayer, recordedUploads } from "../installations/service.test-support";
import { PluginDraftRepository } from "./repository";
import { PluginDraftService } from "./service";

const owner = UserId.make("owner");
const { upload, layer: uploadsLayer } = recordedUploads("Pushed");

const manifest = (packageId: PluginPackageId, overrides: Partial<PluginManifest> = {}) => ({
	...fixtureManifest(packageId),
	hooks: [],
	scripts: [],
	entitySchemas: [],
	signalSchemas: [],
	relationshipSchemas: [],
	...overrides,
});

const versioned = (packageId: PluginPackageId, version: string) =>
	manifest(packageId, { metadata: { ...fixtureManifest(packageId).metadata, version } });

const push = (token: string) =>
	Effect.flatMap(PluginInstallationService, (service) =>
		service.pushPrivatePlugin({ userId: owner, uploadToken: token }),
	);

const readWorkspace = (pluginId: string) =>
	Effect.gen(function* () {
		const workspaces = yield* PluginDraftRepository;
		const [workspace] = yield* workspaces.summaries({ pluginId, ownerUserId: owner });
		assert(workspace);
		return { ...workspace, files: yield* workspaces.readTree(pluginId) };
	});

const pushedFiles = (token: string) => ({ "manifest/plugin.ts": new TextEncoder().encode(token) });

const pluginRow = (pluginId: string) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const [plugin] = yield* session.run((db) =>
			db.select().from(tables.plugin).where(eq(tables.plugin.id, pluginId)),
		);
		assert(plugin);
		const [pending] = yield* session.run((db) =>
			db
				.select({ revisionId: tables.pluginPendingActivation.revisionId })
				.from(tables.pluginPendingActivation)
				.where(eq(tables.pluginPendingActivation.pluginId, pluginId)),
		);
		const [active] = yield* session.run((db) =>
			db
				.select({ contentHash: tables.pluginRevision.contentHash })
				.from(tables.plugin)
				.innerJoin(
					tables.pluginRevision,
					eq(tables.pluginRevision.id, tables.plugin.activeRevisionId),
				)
				.where(eq(tables.plugin.id, pluginId)),
		);
		return { plugin, pending, activeHash: active?.contentHash };
	});

layer(PluginDraftService.layer.pipe(Layer.provideMerge(privatePluginServiceLayer(uploadsLayer))))(
	"private plugin archives in workspaces",
	(it) => {
		it.effect(
			"replaces the draft with each pushed source and records the revision the push staged",
			() =>
				Effect.gen(function* () {
					const packageId = testPluginPackageId();
					const first = upload(versioned(packageId, "1.0.0"));
					const pushed = yield* push(first);
					assert(pushed.status === "active");
					const { plugin } = yield* pluginRow(pushed.pluginId);
					expect(yield* readWorkspace(pushed.pluginId)).toMatchObject({
						origin: "user",
						draftRevision: 1,
						builtDraftRevision: 1,
						files: pushedFiles(first),
						builtRevisionId: plugin.activeRevisionId,
						lastBuild: { diagnostics: [], status: "built", draftRevision: 1 },
					});

					const second = upload(manifest(packageId, { httpOrigins: ["https://api.example.test"] }));
					expect((yield* push(second)).status).toBe("pending");
					const { pending } = yield* pluginRow(pushed.pluginId);
					assert(pending);
					expect(yield* readWorkspace(pushed.pluginId)).toMatchObject({
						draftRevision: 2,
						builtDraftRevision: 2,
						files: pushedFiles(second),
						builtRevisionId: pending.revisionId,
					});
				}),
			testTimeout,
		);

		it.effect(
			"overwrites an assistant's edit with a later push, leaving that edit's draft revision stale",
			() =>
				Effect.gen(function* () {
					const service = yield* PluginDraftService;
					const packageId = testPluginPackageId();
					const pushed = yield* push(upload(versioned(packageId, "1.0.0")));
					const edited = yield* service.writeFiles(
						{ userId: owner, kind: "assistant" },
						{
							expectedDraftRevision: 1,
							pluginId: pushed.pluginId,
							files: { "shared/names.ts": new TextEncoder().encode("export {};\n") },
						},
					);
					expect(edited.draftRevision).toBe(2);

					const latest = upload(versioned(packageId, "1.1.0"));
					expect((yield* push(latest)).status).toBe("active");
					expect(yield* readWorkspace(pushed.pluginId)).toMatchObject({
						origin: "user",
						draftRevision: 3,
						files: pushedFiles(latest),
					});
					assertExitFails(
						yield* Effect.exit(
							service.writeFiles(
								{ userId: owner, kind: "assistant" },
								{ files: {}, expectedDraftRevision: 2, pluginId: pushed.pluginId },
							),
						),
						new PluginConflictError({
							reason: {
								draftRevision: 3,
								code: "draft-revision-stale",
								pluginId: PluginId.make(pushed.pluginId),
							},
						}),
					);
				}),
			testTimeout,
		);

		it.effect(
			"gives a plugin without a workspace one on its next update and removes it on uninstall",
			() =>
				Effect.gen(function* () {
					const service = yield* PluginInstallationService;
					const workspaces = yield* PluginDraftRepository;
					const packageId = testPluginPackageId();
					const installed = yield* service.installPrivatePlugin({
						config: {},
						userId: owner,
						approver: true,
						uploadToken: upload(versioned(packageId, "1.0.0")),
					});
					assert(installed.status === "active");
					expect(
						yield* workspaces.find({ ownerUserId: owner, pluginId: installed.pluginId }),
					).toMatchObject({ origin: "user", draftRevision: 1 });
					yield* workspaces.remove(installed.pluginId);

					const { activeHash } = yield* pluginRow(installed.pluginId);
					assert(activeHash);
					const update = upload(versioned(packageId, "1.1.0"));
					yield* service.updatePrivatePlugin({
						userId: owner,
						approver: true,
						uploadToken: update,
						contentHash: activeHash,
						installationId: installed.id,
					});
					expect(yield* readWorkspace(installed.pluginId)).toMatchObject({
						origin: "user",
						draftRevision: 1,
						files: pushedFiles(update),
					});

					yield* service.uninstallPlugin(owner, installed.id, installed.activationId);
					expect(yield* workspaces.find({ ownerUserId: owner, pluginId: installed.pluginId })).toBe(
						null,
					);
				}),
			testTimeout,
		);
	},
);
