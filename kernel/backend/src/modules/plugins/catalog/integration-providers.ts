import type { SourcePlan } from "@ryot-app/contract/modules/plugins/execution";
import type { IngestionReadinessMetadata } from "@ryot-app/contract/modules/plugins/ingestion-readiness";
import type { PluginIntegrationProvider } from "@ryot-app/contract/modules/plugins/manifest";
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
import type { Entitlement } from "@ryot-app/contract/schema/entitlement";
import type { AppSchema } from "@ryot-app/contract/schema/property-schema";
import type { Message } from "@ryot-app/i18n/message";
import { and, eq, isNotNull, isNull, type SQL, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { DefinitionCatalog } from "#modules/definitions/catalog";
import { DatabaseSession } from "#platform/db/session";
import * as schema from "#schema/tables/combined";
import { userIntegrationProvider as provider } from "#schema/user-catalog";

import { type CatalogScript, catalogScriptFields } from "../packages/persisted-projections";
import { ingestionReadinessMetadata } from "./readiness-metadata";
import type { pluginConfigContextFor } from "./runtime-resolver";

export type ResolvedIntegrationProvider = {
	readonly script: null | CatalogScript;
	readonly provider: RegisteredIntegrationProvider;
};

export type RegisteredIntegrationProvider = {
	readonly slug: string;
	readonly name: Message;
	readonly pluginId: string;
	readonly description: Message;
	readonly installationId: string;
	readonly settingsSchema: AppSchema;
	readonly scriptSlug: null | string;
	readonly packageId: PluginPackageId;
	readonly plan?: undefined | SourcePlan;
	readonly pluginScope: "user" | "system";
	readonly entitlement: null | Entitlement;
	readonly reference: DeclarationReference;
	readonly lot: PluginIntegrationProvider["lot"];
	readonly readinessMetadata: IngestionReadinessMetadata;
	readonly configContext: ReturnType<typeof pluginConfigContextFor>;
};

const queryProvidersForSession = (
	database: DatabaseSession["Service"],
	catalogs: DefinitionCatalog["Service"],
) =>
	Effect.fn(function* (userId: UserId, filter?: SQL) {
		const rows = yield* database.run((db) =>
			db
				.select({
					lot: provider.lot,
					plan: provider.plan,
					slug: provider.slug,
					name: provider.name,
					pluginId: provider.pluginId,
					script: catalogScriptFields,
					packageId: provider.packageId,
					scriptSlug: provider.scriptSlug,
					pluginScope: provider.pluginScope,
					description: provider.description,
					entitlement: provider.entitlement,
					installationId: provider.installationId,
					settingsSchema: provider.settingsSchema,
					pluginRevisionId: provider.pluginRevisionId,
					configRevisionId: provider.configRevisionId,
					configuredKeys: sql<
						ReadonlyArray<string>
					>`coalesce(${schema.pluginConfigRevision.configuredKeys}, '{}')`,
				})
				.from(provider)
				.leftJoin(
					schema.pluginConfigRevision,
					and(
						eq(schema.pluginConfigRevision.id, provider.configRevisionId),
						eq(schema.pluginConfigRevision.pluginRevisionId, provider.pluginRevisionId),
						sql`${schema.pluginConfigRevision.ownerUserId} is not distinct from case when ${provider.pluginScope} = 'user' then ${provider.userId} else null end`,
						sql`${schema.pluginConfigRevision.pluginInstallationId} is not distinct from case when ${provider.pluginScope} = 'user' then ${provider.installationId} else null end`,
					),
				)
				.leftJoin(
					schema.sandboxScript,
					and(
						eq(schema.sandboxScript.id, provider.scriptId),
						eq(schema.sandboxScript.pluginRevisionId, provider.pluginRevisionId),
					),
				)
				.where(and(eq(provider.userId, userId), isNotNull(provider.pluginId), filter)),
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
					pluginScope,
					configuredKeys,
					installationId,
					configRevisionId,
					pluginRevisionId,
					...row
				}): ReadonlyArray<ResolvedIntegrationProvider> => {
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

					const result: ResolvedIntegrationProvider = {
						script: script && { ...script, pluginId, id: SandboxScriptId.make(script.id) },
						provider: {
							plan: plan ?? undefined,
							readinessMetadata: ingestionReadinessMetadata(
								sections,
								configuredKeys,
								configRevisionId !== null,
							),
							...row,
							pluginId,
							packageId,
							pluginScope,
							installationId,
							reference: { slug: row.slug, owner: definitionOwner(pluginId) },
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
					left.provider.packageId.localeCompare(right.provider.packageId) ||
					left.provider.slug.localeCompare(right.provider.slug),
			);
	});

export class IntegrationProviderCatalog extends Context.Service<IntegrationProviderCatalog>()(
	"@ryot-app/kernel-backend/modules/plugins/catalog/integration-providers/IntegrationProviderCatalog",
	{
		make: Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const queryProviders = queryProvidersForSession(database, yield* DefinitionCatalog);
			const listResolvedForUser = Effect.fn("IntegrationProviderCatalog.listResolvedForUser")(
				(userId: UserId) => queryProviders(userId),
			);

			const findForUser = Effect.fn("IntegrationProviderCatalog.findForUser")(function* (
				userId: UserId,
				reference: DeclarationReference,
			) {
				const pluginId = definitionOwnerPluginId(reference.owner);
				if (pluginId === null) {
					return null;
				}
				const [resolved] = yield* queryProviders(
					userId,
					and(eq(provider.slug, reference.slug), eq(provider.pluginId, pluginId)),
				);
				return resolved?.provider ?? null;
			});

			const resolveOwnedForUser = Effect.fn("IntegrationProviderCatalog.resolveOwnedForUser")(
				function* (userId: UserId, providerSlug: string, installationId: string) {
					const [resolved] = yield* queryProviders(
						userId,
						and(eq(provider.slug, providerSlug), eq(provider.installationId, installationId)),
					);
					return resolved ?? null;
				},
			);

			const findOwnedForUser = Effect.fn("IntegrationProviderCatalog.findOwnedForUser")(function* (
				userId: UserId,
				providerSlug: string,
				installationId: string,
			) {
				return (yield* resolveOwnedForUser(userId, providerSlug, installationId))?.provider ?? null;
			});

			const findName = Effect.fn("IntegrationProviderCatalog.findName")(function* (
				userId: UserId,
				providerSlug: string,
				installationId: null | string,
			) {
				const [row] = yield* database.run((db) =>
					db
						.select({ name: provider.name })
						.from(provider)
						.where(
							and(
								eq(provider.userId, userId),
								eq(provider.slug, providerSlug),
								installationId === null
									? isNull(provider.installationId)
									: eq(provider.installationId, installationId),
							),
						),
				);
				return row?.name ?? null;
			});

			return { findName, findForUser, findOwnedForUser, listResolvedForUser, resolveOwnedForUser };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(DefinitionCatalog.layer),
	);
}
