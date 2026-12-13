import { expect } from "bun:test";

import type { PluginTemplateName } from "@ryot-io/contract/modules/plugins/workspaces";
import { WORKSPACE_VERSION } from "@ryot-io/contract/modules/system/version";
import { pluginPackageIdFromSegments, UserId } from "@ryot-io/contract/schema/brands";
import { writePluginArchive } from "@ryot-io/plugin-archive";
import type { PluginSourceTree } from "@ryot-io/plugin-archive/source";
import { assert } from "@ryot-io/testing/assert";
import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Effect, Layer, Stream } from "effect";

import { ObjectStorageService } from "#modules/assets/storage/object-storage";
import { UploadIntentsService } from "#modules/assets/uploads/intents";
import { ServerRelease } from "#platform/build-info";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import { pluginSourceBuilderTestLayer } from "../builds/builder.test-support";
import { PluginInstallationService } from "../installations/service";
import { privatePluginServiceLayer } from "../installations/service.test-support";
import { PluginWorkspaceService } from "./service";
import { renderPluginTemplate } from "./templates";

const owner = UserId.make("owner");
const actor = { userId: owner, kind: "assistant" } as const;

/** Uploads of template trees, each served as an archive of the server's release. */
const uploads = new Map<string, PluginSourceTree>();

const uploadsLayer = Layer.mergeAll(
	pluginSourceBuilderTestLayer,
	Layer.mock(UploadIntentsService)({
		deleteTemporaryUpload: () => Effect.void,
		claimTemporaryUpload: (token) =>
			Effect.succeed({
				intentId: token,
				derivative: null,
				fileName: "plugin.zip",
				resolvedPath: "/tmp/plugin.zip",
				leaseExpiresAt: "2026-08-27T00:00:00.000Z",
				locator: { key: token, type: "local" as const },
			}),
	}),
	Layer.mock(ObjectStorageService)({
		openObject: (locator) =>
			Effect.map(ServerRelease, (ryotRelease) => {
				const source = uploads.get(locator.key);
				assert(source);
				return Stream.make(writePluginArchive({ source, ryotRelease }));
			}),
	}),
);

/** Installs `template` as a sibling of a workspace's plugin, approving a review that needs it. */
const installTemplate = (template: PluginTemplateName, slug: string) =>
	Effect.gen(function* () {
		const service = yield* PluginInstallationService;
		const token = `${slug}-installed`;
		uploads.set(
			token,
			renderPluginTemplate(template, {
				name: "Notes",
				packageId: pluginPackageIdFromSegments({ name: token, publisher: "owner" }),
			}),
		);
		const installed = yield* service.installPrivatePlugin({
			config: {},
			userId: owner,
			approver: false,
			uploadToken: token,
		});
		const session = yield* DatabaseSession;
		const [pending] = yield* session.run((db) =>
			db
				.select()
				.from(tables.pluginPendingActivation)
				.where(eq(tables.pluginPendingActivation.pluginId, installed.pluginId)),
		);
		if (pending !== undefined) {
			yield* service.approvePendingActivation({
				userId: owner,
				firstParty: true,
				pendingActivationId: pending.id,
				reviewRevision: pending.reviewRevision,
			});
		}
		const [plugin] = yield* session.run((db) =>
			db
				.select({ status: tables.plugin.status })
				.from(tables.plugin)
				.where(eq(tables.plugin.id, installed.pluginId)),
		);
		return { plugin, installed: installed.status, changes: pending?.review.changes ?? [] };
	});

layer(
	PluginWorkspaceService.layer.pipe(
		Layer.provideMerge(privatePluginServiceLayer(uploadsLayer)),
		Layer.merge(Layer.succeed(ServerRelease, WORKSPACE_VERSION)),
	),
	{ excludeTestServices: true },
)("plugin templates", (it) => {
	for (const { changes, template } of [
		{ changes: [], template: "blank" },
		{ changes: [], template: "screen" },
		{
			template: "tracker",
			changes: [
				{ auth: "user", reason: "added", kind: "operation", title: "Log item" },
				{ kind: "entity-type" },
				{ kind: "event-type" },
			],
		},
		{
			template: "provider",
			changes: [
				{ kind: "site", origin: "https://api.example.com" },
				{ kind: "entity-type" },
				{ kind: "provider" },
				{ kind: "capability", capability: "httpCall" },
			],
		},
	] as const) {
		it.effect(
			`builds a plugin created from the ${template} template and activates it`,
			() =>
				Effect.gen(function* () {
					const service = yield* PluginWorkspaceService;
					const slug = `${template}-${yield* randomUuid}`;
					const created = yield* service.createFromTemplate(actor, {
						slug,
						template,
						name: "Notes",
					});
					expect(created).toMatchObject({ draftRevision: 1, packageId: `owner/${slug}` });
					const built = yield* service.build(owner, {
						draftRevision: 1,
						pluginId: created.pluginId,
					});
					expect(built.build).toMatchObject({ changes, warnings: [], status: "built" });

					expect(yield* installTemplate(template, slug)).toMatchObject({
						changes,
						plugin: { status: "active" },
						installed: changes.length === 0 ? "active" : "pending",
					});
				}),
			testTimeout,
		);
	}
});
