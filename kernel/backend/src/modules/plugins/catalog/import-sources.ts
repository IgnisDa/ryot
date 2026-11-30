import type { IngestionReadinessMetadata } from "@ryot-app/contract/modules/plugins/ingestion-readiness";
import type {
	PluginConfigSchema,
	PluginImportSource,
} from "@ryot-app/contract/modules/plugins/manifest";
import {
	type DeclarationReference,
	definitionOwner,
	definitionOwnerPluginId,
} from "@ryot-app/contract/modules/plugins/references";
import {
	type PluginPackageId,
	SandboxScriptId,
	type UserId,
} from "@ryot-app/contract/schema/brands";
import type { AppSchema } from "@ryot-app/contract/schema/property-schema";
import type { Message } from "@ryot-app/i18n/message";
import { and, eq, isNotNull, type SQL, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { DefinitionCatalog } from "#modules/definitions/catalog";
import { DatabaseSession } from "#platform/db/session";
import * as schema from "#schema/tables/combined";
import type { StoredExportHelp } from "#schema/tables/definitions";
import { userImportSource as view } from "#schema/user-catalog";

import { type CatalogScript, catalogScriptFields } from "../packages/persisted-projections";
import { ingestionReadinessMetadata } from "./readiness-metadata";
import type { pluginConfigContextFor } from "./runtime-resolver";

export type RegisteredImportSource = Omit<
	PluginImportSource,
	"name" | "exportHelp" | "inputSchema" | "description"
> & {
	readonly name: Message;
	readonly pluginId: string;
	readonly description: Message;
	readonly inputSchema: AppSchema;
	readonly installationId: string;
	readonly packageId: PluginPackageId;
	readonly exportHelp?: StoredExportHelp;
	readonly pluginScope: "user" | "system";
	readonly reference: DeclarationReference;
	readonly configSchema: PluginConfigSchema;
	readonly readinessMetadata: IngestionReadinessMetadata;
	readonly requiredPluginConfigKeys: ReadonlyArray<string>;
	readonly configuredPluginConfigKeys: ReadonlyArray<string>;
	readonly configContext: ReturnType<typeof pluginConfigContextFor>;
};

const querySourcesForSession = (
	database: DatabaseSession["Service"],
	catalogs: DefinitionCatalog["Service"],
) =>
	Effect.fn(function* (userId: UserId, filter?: SQL) {
		const rows = yield* database.run((db) =>
			db
				.select({
					plan: view.plan,
					slug: view.slug,
					name: view.name,
					pluginId: view.pluginId,
					packageId: view.packageId,
					script: catalogScriptFields,
					exportHelp: view.exportHelp,
					pluginScope: view.pluginScope,
					description: view.description,
					inputSchema: view.inputSchema,
					workflowSlug: view.workflowSlug,
					installationId: view.installationId,
					pluginRevisionId: view.pluginRevisionId,
					configRevisionId: view.configRevisionId,
					requiredPluginConfigKeys: view.requiredPluginConfigKeys,
					configuredPluginConfigKeys: sql<
						ReadonlyArray<string>
					>`coalesce(${schema.pluginConfigRevision.configuredKeys}, '{}')`,
				})
				.from(view)
				.leftJoin(
					schema.sandboxScript,
					and(
						eq(schema.sandboxScript.id, view.workflowScriptId),
						eq(schema.sandboxScript.pluginRevisionId, view.pluginRevisionId),
					),
				)
				.leftJoin(
					schema.pluginConfigRevision,
					and(
						eq(schema.pluginConfigRevision.id, view.configRevisionId),
						eq(schema.pluginConfigRevision.pluginRevisionId, view.pluginRevisionId),
						sql`${schema.pluginConfigRevision.ownerUserId} is not distinct from case when ${view.pluginScope} = 'user' then ${view.userId} else null end`,
						sql`${schema.pluginConfigRevision.pluginInstallationId} is not distinct from case when ${view.pluginScope} = 'user' then ${view.installationId} else null end`,
					),
				)
				.where(and(eq(view.userId, userId), isNotNull(view.pluginId), filter)),
		);
		const revisionOf = yield* catalogs.revisions(
			rows.flatMap(({ pluginRevisionId }) => (pluginRevisionId === null ? [] : [pluginRevisionId])),
		);
		return rows
			.flatMap(
				({
					plan,
					script,
					pluginId,
					packageId,
					exportHelp,
					pluginScope,
					installationId,
					configRevisionId,
					pluginRevisionId,
					...row
				}): ReadonlyArray<{
					readonly script: null | CatalogScript;
					readonly source: RegisteredImportSource;
				}> => {
					if (
						pluginId === null ||
						packageId === null ||
						installationId === null ||
						pluginRevisionId === null ||
						pluginScope === null
					) {
						return [];
					}
					const { sections } = revisionOf(pluginRevisionId);

					const result: {
						readonly script: null | CatalogScript;
						readonly source: RegisteredImportSource;
					} = {
						script: script && { ...script, pluginId, id: SandboxScriptId.make(script.id) },
						source: {
							readinessMetadata: ingestionReadinessMetadata(
								sections,
								row.configuredPluginConfigKeys,
								configRevisionId !== null,
							),
							...(plan ? { plan } : {}),
							...row,
							pluginId,
							packageId,
							pluginScope,
							installationId,
							reference: { slug: row.slug, owner: definitionOwner(pluginId) },
							...(exportHelp ? { exportHelp } : {}),
							configSchema: sections.configSchema,
							configContext: {
								pluginRevisionId,
								kind: "revision" as const,
								configSchema: sections.configSchema,
								pluginConfigRevisionId: configRevisionId,
								ownerUserId: pluginScope === "user" ? userId : null,
							},
						},
					};
					return [result];
				},
			)
			.sort(
				(left, right) =>
					left.source.packageId.localeCompare(right.source.packageId) ||
					left.source.slug.localeCompare(right.source.slug),
			);
	});

export class ImportSourceCatalog extends Context.Service<ImportSourceCatalog>()(
	"@ryot-app/kernel-backend/modules/plugins/catalog/import-sources/ImportSourceCatalog",
	{
		make: Effect.gen(function* () {
			const querySources = querySourcesForSession(yield* DatabaseSession, yield* DefinitionCatalog);
			const listForUser = Effect.fn("ImportSourceCatalog.listForUser")(function* (userId: UserId) {
				return (yield* querySources(userId)).map(({ source, script }) => ({
					source,
					hasActiveWorkflow: script !== null,
				}));
			});

			const resolveForUser = Effect.fn("ImportSourceCatalog.resolveForUser")(function* (
				userId: UserId,
				reference: DeclarationReference,
			) {
				const pluginId = definitionOwnerPluginId(reference.owner);
				if (pluginId === null) {
					return null;
				}
				const [resolved] = yield* querySources(
					userId,
					and(eq(view.slug, reference.slug), eq(view.pluginId, pluginId)),
				);
				return resolved ?? null;
			});
			const resolveOwnedForUser = Effect.fn("ImportSourceCatalog.resolveOwnedForUser")(function* (
				userId: UserId,
				sourceSlug: string,
				installationId: string,
			) {
				const [resolved] = yield* querySources(
					userId,
					and(eq(view.slug, sourceSlug), eq(view.installationId, installationId)),
				);
				return resolved ?? null;
			});

			return { listForUser, resolveForUser, resolveOwnedForUser };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(DefinitionCatalog.layer),
	);
}
