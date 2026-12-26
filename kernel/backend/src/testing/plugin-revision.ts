import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { pluginNetworkAccess } from "@ryot-io/contract/modules/plugins/manifest/network-access";
import { WORKSPACE_VERSION } from "@ryot-io/contract/modules/system/version";
import type { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { eq, sql } from "drizzle-orm";
import { Effect, Schema } from "effect";

import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

const ManifestJson = Schema.fromJsonString(Schema.Unknown);

const emptyManifest = (packageId: PluginPackageId): PluginManifest => ({
	crons: [],
	hooks: [],
	folds: [],
	scripts: [],
	workflows: [],
	providers: [],
	operations: [],
	savedViews: [],
	entitySchemas: [],
	signalSchemas: [],
	userBootstrap: [],
	importSources: [],
	httpRateLimits: [],
	calendarSources: [],
	relationshipSchemas: [],
	integrationProviders: [],
	ryotRelease: WORKSPACE_VERSION,
	configSchema: { fields: {}, unknownKeys: "strict" },
	metadata: {
		packageId,
		icon: "puzzle",
		version: "1.0.0",
		name: { key: "plugin.name" },
		description: { key: "plugin.description" },
	},
});

/**
 * Seeds an active plugin, system unless `ownerId` is given, whose revision `revisionId` has an empty
 * manifest, installed and initialized for each of `userIds` as `<pluginId>:<userId>`. A test inserts
 * the definitions it reads against `revisionId` itself. `storedManifest` replaces the stored
 * manifest document only, for revisions an older or newer release wrote.
 */
export const seedPluginRevision = Effect.fn("seedPluginRevision")(function* (input: {
	readonly pluginId: string;
	readonly ownerId?: string;
	readonly revisionId: string;
	readonly packageId: PluginPackageId;
	readonly userIds: ReadonlyArray<string>;
	readonly storedManifest?: (manifest: PluginManifest) => unknown;
}) {
	const session = yield* DatabaseSession;
	const manifest = emptyManifest(input.packageId);
	const { metadata, ...sections } = manifest;
	const stored =
		input.storedManifest === undefined
			? manifest
			: sql`${yield* Schema.encodeEffect(ManifestJson)(input.storedManifest(manifest))}::jsonb`;
	yield* session.run((db) =>
		Effect.gen(function* () {
			yield* db
				.insert(tables.plugin)
				.values({
					id: input.pluginId,
					status: "inactive",
					packageId: input.packageId,
					ownerId: input.ownerId ?? null,
				});
			yield* db
				.insert(tables.pluginSource)
				.values({ hash: input.revisionId })
				.onConflictDoNothing();
			yield* db
				.insert(tables.pluginRevision)
				.values({
					...sections,
					...metadata,
					manifest: stored,
					id: input.revisionId,
					pluginId: input.pluginId,
					sourceHash: input.revisionId,
					contentHash: input.revisionId,
					clientConfigSchema: { fields: {} },
					sandboxAuthority: {
						scriptKinds: {},
						workflowScripts: {},
						packageId: input.packageId,
						userBootstrapScriptSlugs: [],
						configSchema: manifest.configSchema,
						network: pluginNetworkAccess(manifest),
						schemaScope: {
							eventSchemas: [],
							entitySchemaSlugs: [],
							signalSchemaSlugs: [],
							relationshipSchemaSlugs: [],
						},
					},
				});
			yield* db
				.update(tables.plugin)
				.set({ status: "active", activeRevisionId: input.revisionId })
				.where(eq(tables.plugin.id, input.pluginId));
			if (input.userIds.length > 0) {
				yield* db
					.insert(tables.pluginInstallation)
					.values(
						input.userIds.map((userId) => ({
							userId,
							isInitialized: true,
							pluginId: input.pluginId,
							id: `${input.pluginId}:${userId}`,
						})),
					);
			}
		}),
	);
});
