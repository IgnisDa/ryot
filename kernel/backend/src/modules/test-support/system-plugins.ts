import {
	TestSupportConflict,
	type TestSupportInstallSystemPluginBodyBase64,
	TestSupportNotFound,
	TestSupportOperationFailure,
} from "@ryot-io/contract/modules/test-support/schemas";
import { PluginId, PluginRevisionId, SandboxScriptId } from "@ryot-io/contract/schema/brands";
import { pluginSourceHash } from "@ryot-io/plugin-archive/source";
import { PluginClientArtifactFromBase64 } from "@ryot-io/plugin-client-contract";
import { and, asc, eq, isNull } from "drizzle-orm";
import { Effect, Schema } from "effect";

import { PluginIngestionService } from "#modules/plugins/packages/ingestion-service";
import { PluginRepository } from "#modules/plugins/packages/repository";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

const decodeCompiledClient = Schema.decodeUnknownEffect(PluginClientArtifactFromBase64);

/** Changes the system plugin set through the same synchronization that installs shipped plugins. */
export const makeSystemPlugins = Effect.gen(function* () {
	const database = yield* DatabaseSession;
	const plugins = yield* PluginRepository;
	const ingestion = yield* PluginIngestionService;

	const install = Effect.fn("TestSupportSystemPlugins.install")(function* ({
		source,
		compiledClient,
		...input
	}: TestSupportInstallSystemPluginBodyBase64) {
		yield* ingestion.synchronizeSystemPlugins(
			[
				{
					...input,
					source: { files: source, hash: pluginSourceHash(source) },
					...(compiledClient === undefined
						? {}
						: { compiledClient: yield* decodeCompiledClient(compiledClient) }),
				},
			],
			Effect.void,
		);
		const { packageId } = input.manifest.metadata;
		const [plugin] = yield* database.run((db) =>
			db
				.select({
					pluginId: tables.plugin.id,
					activationId: tables.plugin.activationId,
					activePluginRevisionId: tables.plugin.activeRevisionId,
				})
				.from(tables.plugin)
				.where(
					and(
						isNull(tables.plugin.ownerId),
						eq(tables.plugin.status, "active"),
						eq(tables.plugin.packageId, packageId),
					),
				)
				.limit(1),
		);
		if (!plugin?.activePluginRevisionId) {
			return yield* new TestSupportOperationFailure({
				reason: {
					code: "operation-failed",
					diagnostic: `Plugin '${packageId}' was not persisted after ingestion`,
				},
			});
		}
		const activePluginRevisionId = PluginRevisionId.make(plugin.activePluginRevisionId);
		const scripts = yield* database.run((db) =>
			db
				.select({ id: tables.sandboxScript.id, slug: tables.sandboxScript.slug })
				.from(tables.sandboxScript)
				.where(eq(tables.sandboxScript.pluginRevisionId, activePluginRevisionId))
				.orderBy(asc(tables.sandboxScript.slug)),
		);
		return {
			installationId: null,
			activePluginRevisionId,
			configRevisionId: null,
			activationId: plugin.activationId,
			pluginId: PluginId.make(plugin.pluginId),
			scripts: scripts.map(({ id, slug }) => ({ slug, id: SandboxScriptId.make(id) })),
		};
	});

	const uninstall = Effect.fn("TestSupportSystemPlugins.uninstall")(function* (
		pluginId: PluginId,
		activationId: string,
	) {
		yield* ingestion.synchronizeSystemPlugins(
			[],
			Effect.gen(function* () {
				const plugin = yield* plugins.findActiveSystemPluginById(pluginId);
				if (plugin?.activationId !== activationId) {
					return yield* new TestSupportNotFound({
						reason: {
							code: "resource-not-found",
							diagnostic: `System plugin '${pluginId}' is not installed`,
						},
					});
				}
				if (
					(yield* plugins.hasIntegrationReferences({ pluginId })) ||
					(yield* plugins.hasEntityReferences(pluginId)) ||
					(yield* plugins.hasDefinitionReferences(pluginId))
				) {
					return yield* new TestSupportConflict({
						reason: {
							code: "resource-conflict",
							diagnostic: `System plugin '${pluginId}' is still referenced`,
						},
					});
				}
				return yield* plugins.deactivate(pluginId);
			}),
		);
		return { pluginId };
	});

	return { install, uninstall };
});
