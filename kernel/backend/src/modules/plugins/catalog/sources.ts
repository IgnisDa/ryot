import type { SourcePlan } from "@ryot-io/contract/modules/plugins/execution";
import type { IngestionReadinessMetadata } from "@ryot-io/contract/modules/plugins/ingestion-readiness";
import type {
	PluginBrowserSource,
	PluginConfigSchema,
	PluginIntegrationProvider,
} from "@ryot-io/contract/modules/plugins/manifest";
import {
	type DeclarationReference,
	definitionOwner,
	definitionOwnerPluginId,
} from "@ryot-io/contract/modules/plugins/references";
import {
	type PluginPackageId,
	SandboxScriptId,
	type UserId,
} from "@ryot-io/contract/schema/brands";
import type { Entitlement } from "@ryot-io/contract/schema/entitlement";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import type { Message } from "@ryot-io/i18n/message";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { and, eq, isNotNull, isNull, type SQL, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { DefinitionCatalog } from "#modules/definitions/catalog";
import { DatabaseSession } from "#platform/db/session";
import * as schema from "#schema/tables/combined";
import type { StoredExportHelp } from "#schema/tables/definitions";
import { userImportSource, userIntegrationProvider } from "#schema/user-catalog";

import { type CatalogScript, catalogScriptFields } from "../packages/persisted-projections";
import { ingestionReadinessMetadata } from "./readiness-metadata";
import type { pluginConfigContextFor } from "./runtime-resolver";

export type ResolvedSource<Source extends CatalogSource> = {
	readonly source: Source;
	readonly script: null | CatalogScript;
};

/**
 * A plugin integration provider: a webhook receives deliveries, a sync fetches, a push
 * sends, and a browser reports what a person does on the pages they open.
 */
export type IntegrationSource = SourceFields & {
	readonly scriptSlug: null | string;
	readonly browser?: PluginBrowserSource;
	readonly settingsSchema: PropertySchema;
	readonly entitlement: null | Entitlement;
	readonly capability: "push" | "sync" | "browser" | "webhook";
};

/** A plugin import source a user uploads files or payloads to. */
export type UploadSource = SourceFields & {
	readonly capability: "upload";
	readonly workflowSlug: string;
	readonly inputSchema: PropertySchema;
	readonly exportHelp?: StoredExportHelp;
	readonly configSchema: PluginConfigSchema;
	readonly requiredPluginConfigKeys: ReadonlyArray<string>;
	readonly configuredPluginConfigKeys: ReadonlyArray<string>;
};

/** One entry of the source catalog: what a plugin declares a user can import from, and how. */
type CatalogSource = UploadSource | IntegrationSource;

type SourceFields = {
	readonly slug: string;
	readonly name: Message;
	readonly pluginId: string;
	readonly plan?: SourcePlan;
	readonly description: Message;
	readonly installationId: string;
	readonly packageId: PluginPackageId;
	readonly pluginScope: "user" | "system";
	readonly reference: DeclarationReference;
	readonly readinessMetadata: IngestionReadinessMetadata;
	readonly configContext: ReturnType<typeof pluginConfigContextFor>;
};

const capabilityByLot = {
	push: "push",
	yank: "sync",
	sink: "webhook",
	browser: "browser",
} as const satisfies Record<PluginIntegrationProvider["lot"], IntegrationSource["capability"]>;

/** The integration lot a provider with `capability` runs as. */
export const integrationLot = {
	push: "push",
	sync: "yank",
	webhook: "sink",
	browser: "browser",
} as const satisfies Record<IntegrationSource["capability"], PluginIntegrationProvider["lot"]>;

type SourceView = typeof userImportSource | typeof userIntegrationProvider;

type SourceRow = {
	readonly slug: string;
	readonly name: Message;
	readonly description: Message;
	readonly pluginId: null | string;
	readonly plan: null | SourcePlan;
	readonly installationId: null | string;
	readonly configRevisionId: null | string;
	readonly pluginRevisionId: null | string;
	readonly packageId: null | PluginPackageId;
	readonly configuredKeys: ReadonlyArray<string>;
	readonly pluginScope: null | "user" | "system";
	readonly script: null | ({ readonly id: string } & Omit<CatalogScript, "id" | "pluginId">);
};

const configRevision = (view: SourceView) =>
	and(
		eq(schema.pluginConfigRevision.id, view.configRevisionId),
		eq(schema.pluginConfigRevision.pluginRevisionId, view.pluginRevisionId),
		sql`${schema.pluginConfigRevision.ownerUserId} is not distinct from case when ${view.pluginScope} = 'user' then ${view.userId} else null end`,
		sql`${schema.pluginConfigRevision.pluginInstallationId} is not distinct from case when ${view.pluginScope} = 'user' then ${view.installationId} else null end`,
	);

const configuredKeys = sql<
	ReadonlyArray<string>
>`coalesce(${schema.pluginConfigRevision.configuredKeys}, '{}')`;

const byReference = (view: SourceView, reference: DeclarationReference) => {
	const pluginId = definitionOwnerPluginId(reference.owner);
	return pluginId === null ? null : and(eq(view.slug, reference.slug), eq(view.pluginId, pluginId));
};

const owned = (view: SourceView, slug: string, installationId: string) =>
	and(eq(view.slug, slug), eq(view.installationId, installationId));

export class SourceCatalog extends Context.Service<SourceCatalog>()(
	"@ryot-io/kernel-backend/modules/plugins/catalog/sources/SourceCatalog",
	{
		make: Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const catalogs = yield* DefinitionCatalog;
			/** The plugin rows as sources in package and slug order; kernel rows have no plugin. */
			const resolveRows = Effect.fnUntraced(function* <
				Row extends SourceRow,
				Source extends CatalogSource,
			>(
				userId: UserId,
				rows: ReadonlyArray<Row>,
				toSource: (row: Row, fields: SourceFields) => Source,
			) {
				const revisionOf = yield* catalogs.revisions(
					rows.flatMap(({ pluginRevisionId }) =>
						pluginRevisionId === null ? [] : [pluginRevisionId],
					),
				);
				return rows
					.flatMap((row) => {
						const { plan, script, pluginId, packageId, pluginScope, installationId } = row;
						const { configRevisionId, pluginRevisionId } = row;
						if (
							pluginId === null ||
							packageId === null ||
							pluginScope === null ||
							installationId === null ||
							pluginRevisionId === null
						) {
							return [];
						}
						const { sections } = revisionOf(pluginRevisionId);
						const fields: SourceFields = {
							pluginId,
							packageId,
							pluginScope,
							installationId,
							slug: row.slug,
							name: row.name,
							description: row.description,
							...(plan ? { plan } : {}),
							reference: { slug: row.slug, owner: definitionOwner(pluginId) },
							readinessMetadata: ingestionReadinessMetadata(
								sections,
								row.configuredKeys,
								configRevisionId !== null,
							),
							configContext: {
								pluginRevisionId,
								kind: "revision" as const,
								configSchema: sections.configSchema,
								pluginConfigRevisionId: configRevisionId,
								ownerUserId: pluginScope === "user" ? userId : null,
							},
						};
						return [
							{
								source: toSource(row, fields),
								script: script && { ...script, pluginId, id: SandboxScriptId.make(script.id) },
							},
						];
					})
					.sort(
						(left, right) =>
							compareCodeUnits(left.source.packageId, right.source.packageId) ||
							compareCodeUnits(left.source.slug, right.source.slug),
					);
			});
			const queryUploads = Effect.fn(function* (userId: UserId, filter?: SQL) {
				const view = userImportSource;
				const rows = yield* database.run((db) =>
					db
						.select({
							configuredKeys,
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
						})
						.from(view)
						.leftJoin(
							schema.sandboxScript,
							and(
								eq(schema.sandboxScript.id, view.workflowScriptId),
								eq(schema.sandboxScript.pluginRevisionId, view.pluginRevisionId),
							),
						)
						.leftJoin(schema.pluginConfigRevision, configRevision(view))
						.where(and(eq(view.userId, userId), isNotNull(view.pluginId), filter)),
				);
				return yield* resolveRows(userId, rows, (row, fields): UploadSource => ({
					...fields,
					capability: "upload",
					inputSchema: row.inputSchema,
					workflowSlug: row.workflowSlug,
					configuredPluginConfigKeys: row.configuredKeys,
					configSchema: fields.configContext.configSchema,
					requiredPluginConfigKeys: row.requiredPluginConfigKeys,
					...(row.exportHelp ? { exportHelp: row.exportHelp } : {}),
				}));
			});
			const queryIntegrations = Effect.fn(function* (userId: UserId, filter?: SQL) {
				const view = userIntegrationProvider;
				const rows = yield* database.run((db) =>
					db
						.select({
							lot: view.lot,
							configuredKeys,
							plan: view.plan,
							slug: view.slug,
							name: view.name,
							browser: view.browser,
							pluginId: view.pluginId,
							packageId: view.packageId,
							script: catalogScriptFields,
							scriptSlug: view.scriptSlug,
							pluginScope: view.pluginScope,
							description: view.description,
							entitlement: view.entitlement,
							installationId: view.installationId,
							settingsSchema: view.settingsSchema,
							pluginRevisionId: view.pluginRevisionId,
							configRevisionId: view.configRevisionId,
						})
						.from(view)
						.leftJoin(schema.pluginConfigRevision, configRevision(view))
						.leftJoin(
							schema.sandboxScript,
							and(
								eq(schema.sandboxScript.id, view.scriptId),
								eq(schema.sandboxScript.pluginRevisionId, view.pluginRevisionId),
							),
						)
						.where(and(eq(view.userId, userId), isNotNull(view.pluginId), filter)),
				);
				return yield* resolveRows(userId, rows, (row, fields): IntegrationSource => ({
					...fields,
					scriptSlug: row.scriptSlug,
					entitlement: row.entitlement,
					settingsSchema: row.settingsSchema,
					capability: capabilityByLot[row.lot],
					...(row.browser ? { browser: row.browser } : {}),
				}));
			});
			const listUploads = Effect.fn("SourceCatalog.listUploads")((userId: UserId) =>
				queryUploads(userId),
			);
			const listIntegrations = Effect.fn("SourceCatalog.listIntegrations")((userId: UserId) =>
				queryIntegrations(userId),
			);
			const resolveUpload = Effect.fn("SourceCatalog.resolveUpload")(function* (
				userId: UserId,
				reference: DeclarationReference,
			) {
				const filter = byReference(userImportSource, reference);
				return filter === null ? null : ((yield* queryUploads(userId, filter))[0] ?? null);
			});
			const resolveIntegration = Effect.fn("SourceCatalog.resolveIntegration")(function* (
				userId: UserId,
				reference: DeclarationReference,
			) {
				const filter = byReference(userIntegrationProvider, reference);
				return filter === null ? null : ((yield* queryIntegrations(userId, filter))[0] ?? null);
			});
			const resolveOwnedUpload = Effect.fn("SourceCatalog.resolveOwnedUpload")(function* (
				userId: UserId,
				slug: string,
				installationId: string,
			) {
				const [resolved] = yield* queryUploads(
					userId,
					owned(userImportSource, slug, installationId),
				);
				return resolved ?? null;
			});
			const resolveOwnedIntegration = Effect.fn("SourceCatalog.resolveOwnedIntegration")(function* (
				userId: UserId,
				slug: string,
				installationId: string,
			) {
				const [resolved] = yield* queryIntegrations(
					userId,
					owned(userIntegrationProvider, slug, installationId),
				);
				return resolved ?? null;
			});
			/** The name of the user's integration provider, the kernel's without an installation. */
			const findIntegrationName = Effect.fn("SourceCatalog.findIntegrationName")(function* (
				userId: UserId,
				slug: string,
				installationId: null | string,
			) {
				const view = userIntegrationProvider;
				const [row] = yield* database.run((db) =>
					db
						.select({ name: view.name })
						.from(view)
						.where(
							and(
								eq(view.userId, userId),
								eq(view.slug, slug),
								installationId === null
									? isNull(view.installationId)
									: eq(view.installationId, installationId),
							),
						),
				);
				return row?.name ?? null;
			});

			return {
				listUploads,
				resolveUpload,
				listIntegrations,
				resolveIntegration,
				resolveOwnedUpload,
				findIntegrationName,
				resolveOwnedIntegration,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(DefinitionCatalog.layer),
	);
}
