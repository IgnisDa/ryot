import { DbError } from "@ryot-io/contract/errors";
import {
	type PluginConfigSchema,
	PluginManifest,
} from "@ryot-io/contract/modules/plugins/manifest";
import { stampPropertySchema } from "@ryot-io/contract/modules/plugins/manifest-text";
import { PluginProviderOperation } from "@ryot-io/contract/modules/plugins/provider-inputs";
import {
	type DeclarationReference,
	definitionOwnerPluginId,
	type EntitySchemaReference,
} from "@ryot-io/contract/modules/plugins/references";
import {
	EntitySchemaSlug,
	PluginId,
	type PluginPackageId,
	PluginRevisionId,
	SandboxProviderId,
	SandboxScriptId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { decodeStoredSchema } from "@ryot-io/contract/schema/core";
import type { PluginClientImport } from "@ryot-io/plugin-client-contract";
import { sha256Base64Url } from "@ryot-io/ts-utils/crypto";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { and, asc, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { Cache, Context, Duration, Effect, Exit, Layer, Schema } from "effect";

import { DefinitionCatalog, type UserPlugin } from "#modules/definitions/catalog";
import { isOwnDraftRevision } from "#modules/definitions/read-context";
import { referenceWhere } from "#platform/db/definition-owner";
import { DatabaseSession } from "#platform/db/session";
import * as schema from "#schema/tables/combined";
import { userSandboxProvider } from "#schema/user-catalog";

import { PluginConfigRevisions, resolvePluginConfig } from "../configuration/revisions";
import {
	type PluginInstallationHealth,
	PluginInstallationRepository,
} from "../installations/repository";
import { PluginIngestionFence } from "../packages/ingestion-fence";
import { storedScriptFields } from "../packages/persisted-projections";
import { PluginRepository } from "../packages/repository";

export class UnsupportedProviderOperationError extends Schema.TaggedError<
	UnsupportedProviderOperationError,
	{ readonly brand: unique symbol }
>()("UnsupportedProviderOperationError", {
	providerId: SandboxProviderId,
	operation: PluginProviderOperation,
	providerSlug: Schema.NullOr(Schema.String),
	reason: Schema.Literals(["inactive_provider", "script_unavailable", "unsupported_operation"]),
}) {}

const ExecutablePluginSections = Schema.Struct({
	workflows: PluginManifest.fields.workflows,
	operations: PluginManifest.fields.operations,
	dependencies: PluginManifest.fields.dependencies,
	metadata: Schema.Struct({ name: PluginManifest.fields.metadata.fields.name }),
});

const ClientPluginSection = Schema.Struct({ client: PluginManifest.fields.client });

/** A workspace build of a private plugin, ready to preview; its installation is null before one. */
export type DraftPlugin = Omit<AvailablePlugin, "installationId"> & {
	readonly installationId: null | string;
};

export type AvailablePlugin = Omit<ExecutablePlugin, "manifest"> & {
	readonly clientArtifactHash?: null | string;
	readonly clientImports: readonly PluginClientImport[];
	readonly manifest: ExecutablePlugin["manifest"] & typeof ClientPluginSection.Type;
};

type ExecutablePlugin = {
	readonly id: string;
	readonly isHidden: boolean;
	readonly contentHash: string;
	readonly installationId: string;
	readonly pluginRevisionId: string;
	readonly scope: "user" | "system";
	readonly packageId: PluginPackageId;
	readonly ownerUserId: null | UserId;
	readonly health: PluginInstallationHealth;
	readonly pluginConfigRevisionId: null | string;
	readonly manifest: typeof ExecutablePluginSections.Type;
	readonly compiledHashes: Readonly<Record<string, string>>;
};

const revisionCache = <A>(load: (revisionId: string) => Effect.Effect<A, DbError>) =>
	Cache.makeWith(load, {
		capacity: 256,
		timeToLive: (exit) => (Exit.isFailure(exit) ? Duration.zero : Duration.infinity),
	});

const missingRevision = (revisionId: string) =>
	new DbError({ message: `Plugin revision ${revisionId} is unavailable` });

export const CatalogDefinitionFingerprint = Schema.Struct({
	digest: Schema.String,
	pluginId: Schema.NullOr(PluginId),
});
type CatalogDefinitionFingerprint = typeof CatalogDefinitionFingerprint.Type;

export const catalogDefinitionFingerprint = (definition: {
	readonly pluginId?: null | string | undefined;
}): CatalogDefinitionFingerprint => ({
	digest: sha256Base64Url(stableStringify(definition)),
	pluginId: definition.pluginId == null ? null : PluginId.make(definition.pluginId),
});

export const pluginConfigContextFor = (
	plugin: Pick<ExecutablePlugin, "ownerUserId" | "pluginRevisionId" | "pluginConfigRevisionId">,
	configSchema: PluginConfigSchema,
) => ({
	configSchema,
	kind: "revision" as const,
	ownerUserId: plugin.ownerUserId,
	pluginRevisionId: plugin.pluginRevisionId,
	pluginConfigRevisionId: plugin.pluginConfigRevisionId,
});

const revisionSection = <Key extends "crons" | "userBootstrap">(key: Key) =>
	sql<PluginManifest[Key]>`${schema.pluginRevision[key]}`;

const activeSystemPlugin = and(eq(schema.plugin.status, "active"), isNull(schema.plugin.ownerId));

export const findRevisionScriptForSession = (database: DatabaseSession["Service"]) =>
	Effect.fn(function* (pluginRevisionId: string, scriptSlug: string) {
		const [row] = yield* database.run((db) =>
			db
				.select(storedScriptFields)
				.from(schema.sandboxScript)
				.where(
					and(
						eq(schema.sandboxScript.pluginRevisionId, pluginRevisionId),
						eq(schema.sandboxScript.slug, scriptSlug),
					),
				)
				.limit(1),
		);
		return row ? { ...row, id: SandboxScriptId.make(row.id) } : null;
	});

const findSystemManifestFieldForSession = (database: DatabaseSession["Service"]) =>
	Effect.fn(function* <Key extends "crons" | "userBootstrap">(pluginId: string, key: Key) {
		const [row] = yield* database.run((db) =>
			db
				.select({ value: revisionSection(key), revisionId: schema.pluginRevision.id })
				.from(schema.plugin)
				.innerJoin(
					schema.pluginRevision,
					eq(schema.pluginRevision.id, schema.plugin.activeRevisionId),
				)
				.where(and(activeSystemPlugin, eq(schema.plugin.id, pluginId)))
				.limit(1),
		);
		return row ?? null;
	});

const listSystemManifestFieldForSession = (database: DatabaseSession["Service"]) =>
	Effect.fn(function* <Key extends "crons" | "userBootstrap">(key: Key) {
		return yield* database.run((db) =>
			db
				.select({
					pluginId: schema.plugin.id,
					value: revisionSection(key),
					packageId: schema.plugin.packageId,
				})
				.from(schema.plugin)
				.innerJoin(
					schema.pluginRevision,
					eq(schema.pluginRevision.id, schema.plugin.activeRevisionId),
				)
				.where(activeSystemPlugin),
		);
	});

const byPackageAndSlug = <Entry extends { readonly packageId: PluginPackageId }>(
	entries: Array<Entry>,
	slug: (entry: Entry) => string,
) =>
	entries.sort(
		(left, right) =>
			compareCodeUnits(left.packageId, right.packageId) ||
			compareCodeUnits(slug(left), slug(right)),
	);

export class PluginRuntimeResolver extends Context.Service<PluginRuntimeResolver>()(
	"@ryot-io/kernel-backend/modules/plugins/catalog/runtime-resolver/PluginRuntimeResolver",
	{
		make: Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const findRevisionScript = findRevisionScriptForSession(database);
			const findSystemManifestField = findSystemManifestFieldForSession(database);
			const listSystemManifestField = listSystemManifestFieldForSession(database);
			const findScriptInAvailablePlugin = (plugin: ExecutablePlugin, slug: string) =>
				findRevisionScript(plugin.pluginRevisionId, slug);
			const findWorkflowScriptInAvailablePlugin = (
				plugin: ExecutablePlugin,
				workflowSlug: string,
			) => {
				const slug = plugin.manifest.workflows.find(
					(entry) => entry.slug === workflowSlug,
				)?.scriptSlug;
				return slug ? findRevisionScript(plugin.pluginRevisionId, slug) : Effect.succeed(null);
			};
			const installations = yield* PluginInstallationRepository;
			const repository = yield* PluginRepository;
			const configs = yield* PluginConfigRevisions;
			const catalogs = yield* DefinitionCatalog;
			const lockCatalog = (yield* PluginIngestionFence).lockShared;

			// A revision's row and scripts never change after ingestion, so its decoded sections stay valid.
			const executableSections = yield* revisionCache(
				Effect.fn("PluginRuntimeResolver.loadExecutableSections")(function* (revisionId: string) {
					const [row] = yield* database.run((db) =>
						db
							.select({
								name: schema.pluginRevision.name,
								workflows: schema.pluginRevision.workflows,
								operations: schema.pluginRevision.operations,
								contentHash: schema.pluginRevision.contentHash,
								dependencies: schema.pluginRevision.dependencies,
								compiledHashes: sql<
									Record<string, string>
								>`coalesce((select jsonb_object_agg(s.slug, s.content_hash) from ${schema.sandboxScript} s where s.plugin_revision_id = ${schema.pluginRevision.id}), '{}'::jsonb)`,
							})
							.from(schema.pluginRevision)
							.where(eq(schema.pluginRevision.id, revisionId))
							.limit(1),
					);
					if (!row) {
						return yield* missingRevision(revisionId);
					}
					const { name, workflows, operations, contentHash, dependencies, compiledHashes } = row;
					const manifest = yield* decodeStoredSchema(
						{
							workflows,
							operations,
							metadata: { name },
							...(dependencies ? { dependencies } : {}),
						},
						ExecutablePluginSections,
						`Plugin revision ${revisionId} has an invalid retained manifest`,
					);
					return { manifest, contentHash, compiledHashes };
				}),
			);
			const clientSections = yield* revisionCache(
				Effect.fn("PluginRuntimeResolver.loadClientSection")(function* (revisionId: string) {
					const [row] = yield* database.run((db) =>
						db
							.select({
								client: schema.pluginRevision.client,
								clientArtifactHash: schema.pluginRevision.clientArtifactHash,
								clientImports: sql<
									readonly PluginClientImport[]
								>`coalesce(${schema.clientArtifact.imports}, '[]'::jsonb)`,
							})
							.from(schema.pluginRevision)
							.leftJoin(
								schema.clientArtifact,
								eq(schema.clientArtifact.hash, schema.pluginRevision.clientArtifactHash),
							)
							.where(eq(schema.pluginRevision.id, revisionId))
							.limit(1),
					);
					if (!row) {
						return yield* missingRevision(revisionId);
					}
					const { client, ...artifact } = row;
					const section = yield* decodeStoredSchema(
						client ? { client } : {},
						ClientPluginSection,
						`Plugin revision ${revisionId} has an invalid retained client manifest`,
					);
					return { ...artifact, section };
				}),
			);

			const queryExecutablePlugins = Effect.fn(function* (
				userId: UserId,
				visibility: "listed" | "executable",
				filter: (plugin: UserPlugin) => boolean = () => true,
			) {
				const plugins = (yield* catalogs.userPlugins(userId)).filter(
					(plugin) =>
						(visibility === "listed" ? plugin.isListed : plugin.isExecutable) && filter(plugin),
				);
				const result = yield* Effect.forEach(plugins, (plugin) =>
					Effect.map(
						Cache.get(executableSections, plugin.activeRevisionId),
						(sections): ExecutablePlugin => ({
							...sections,
							id: plugin.pluginId,
							scope: plugin.scope,
							health: plugin.health,
							isHidden: plugin.isHidden,
							packageId: plugin.packageId,
							installationId: plugin.installationId,
							pluginRevisionId: plugin.activeRevisionId,
							pluginConfigRevisionId: plugin.configRevisionId,
							ownerUserId: plugin.ownerUserId ? UserId.make(plugin.ownerUserId) : null,
						}),
					),
				);
				return result.sort((a, b) => compareCodeUnits(a.packageId, b.packageId));
			});

			const listPluginsAvailableToUser = Effect.fn(
				"PluginRuntimeResolver.listPluginsAvailableToUser",
			)(function* (userId: UserId, listed = false) {
				const plugins = yield* queryExecutablePlugins(userId, listed ? "listed" : "executable");
				return yield* Effect.forEach(plugins, (plugin) =>
					Effect.map(
						Cache.get(clientSections, plugin.pluginRevisionId),
						({ section, ...artifact }): AvailablePlugin => ({
							...plugin,
							...artifact,
							manifest: { ...plugin.manifest, ...section },
						}),
					),
				);
			});
			const listOperationsAvailableToUser = Effect.fn(
				"PluginRuntimeResolver.listOperationsAvailableToUser",
			)(function* (userId: UserId, includeTrackers = false) {
				const plugins = yield* queryExecutablePlugins(userId, "executable");
				if (plugins.length === 0) {
					return [];
				}
				const scripts = yield* database.run((db) =>
					db
						.select({
							slug: schema.sandboxScript.slug,
							revisionId: schema.sandboxScript.pluginRevisionId,
						})
						.from(schema.sandboxScript)
						.where(
							and(
								inArray(
									schema.sandboxScript.pluginRevisionId,
									plugins.map((plugin) => plugin.pluginRevisionId),
								),
								sql`${schema.sandboxScript.metadata} ->> 'kind' = 'operation'`,
							),
						),
				);
				const available = new Set(
					scripts.map(({ slug, revisionId }) => stableStringify([revisionId, slug])),
				);
				return yield* Effect.forEach(
					plugins,
					Effect.fnUntraced(function* (plugin) {
						const trackers =
							includeTrackers &&
							plugin.manifest.operations.some(
								(operation) => operation.auth === "user" && operation.numericAction,
							)
								? (yield* Cache.get(clientSections, plugin.pluginRevisionId)).section.client
										?.trackers
								: undefined;
						return plugin.manifest.operations.flatMap((operation) =>
							available.has(stableStringify([plugin.pluginRevisionId, operation.scriptSlug]))
								? [{ plugin, trackers, operation }]
								: [],
						);
					}),
				).pipe(Effect.map((groups) => groups.flat()));
			});
			const resolveUserPackage = Effect.fn("PluginRuntimeResolver.resolveUserPackage")(function* (
				userId: UserId,
				packageId: PluginPackageId,
			) {
				const userPlugin = schema.userPlugin;
				const rows = yield* database.run((db) =>
					db
						.select({
							scope: userPlugin.scope,
							health: userPlugin.health,
							pluginId: userPlugin.pluginId,
							incompatibilityReason: schema.pluginInstallation.incompatibilityReason,
						})
						.from(userPlugin)
						.innerJoin(
							schema.pluginInstallation,
							eq(schema.pluginInstallation.id, userPlugin.installationId),
						)
						.where(and(eq(userPlugin.userId, userId), eq(userPlugin.packageId, packageId))),
				);
				const isQuarantined = (row: (typeof rows)[number]) =>
					row.health === "incompatible" &&
					row.incompatibilityReason === "package-identity-conflict";
				const effective = rows.filter((row) => !isQuarantined(row));
				if (effective.length > 1) {
					return yield* Effect.die(
						new Error(`User ${userId} has multiple effective installations of ${packageId}`),
					);
				}
				const [selected] = effective;
				if (selected) {
					return { kind: "effective" as const, pluginId: PluginId.make(selected.pluginId) };
				}
				const quarantined = rows.find((row) => row.scope === "user" && isQuarantined(row));
				return quarantined
					? { kind: "quarantined" as const, pluginId: PluginId.make(quarantined.pluginId) }
					: { kind: "absent" as const };
			});
			const findPluginAvailableToUser = Effect.fn(function* (userId: UserId, pluginId: string) {
				const [plugin] = yield* queryExecutablePlugins(
					userId,
					"executable",
					(candidate) => candidate.pluginId === pluginId,
				);
				return plugin ?? null;
			});
			const findWorkflowScriptAvailableToUser = Effect.fn(function* (
				userId: UserId,
				pluginId: string,
				workflowSlug: string,
				pluginInstallationId: string,
			) {
				const plugin = yield* findPluginAvailableToUser(userId, pluginId);
				return plugin?.installationId === pluginInstallationId
					? yield* findWorkflowScriptInAvailablePlugin(plugin, workflowSlug)
					: null;
			});
			const findScriptAvailableToUser = Effect.fn(function* (
				userId: UserId,
				pluginId: string,
				scriptSlug: string,
			) {
				const plugin = yield* findPluginAvailableToUser(userId, pluginId);
				return plugin ? yield* findScriptInAvailablePlugin(plugin, scriptSlug) : null;
			});
			const findOperationAvailableToUser = Effect.fn(function* (input: {
				userId: UserId;
				pluginId: string;
				operationSlug: string;
			}) {
				const plugin = yield* findPluginAvailableToUser(input.userId, input.pluginId);
				const operation = plugin?.manifest.operations.find(
					({ slug }) => slug === input.operationSlug,
				);
				const script =
					plugin && operation
						? yield* findScriptInAvailablePlugin(plugin, operation.scriptSlug)
						: null;
				return plugin && operation && script?.metadata.kind === "operation"
					? { plugin, script, operation }
					: null;
			});
			/**
			 * The draft configuration a dry run of the owner's workspace build `revisionId` runs under: the
			 * owner's installed configuration resolved for the build, or an empty one before the plugin is
			 * installed.
			 */
			const draftConfigRevision = Effect.fn("PluginRuntimeResolver.draftConfigRevision")(
				function* (input: {
					readonly userId: UserId;
					readonly pluginId: string;
					readonly revisionId: string;
				}) {
					const [revision] = yield* database.run((db) =>
						db
							.select({ configSchema: schema.pluginRevision.configSchema })
							.from(schema.pluginRevision)
							.where(eq(schema.pluginRevision.id, input.revisionId))
							.limit(1),
					);
					if (!revision) {
						return yield* missingRevision(input.revisionId);
					}
					const installation = yield* installations.findByUserAndPlugin(
						input.userId,
						input.pluginId,
					);
					return yield* configs.create({
						scope: "draft",
						ownerUserId: input.userId,
						pluginInstallationId: null,
						pluginRevisionId: input.revisionId,
						properties: yield* resolvePluginConfig(
							revision.configSchema,
							installation?.config ?? {},
							undefined,
						),
					});
				},
			);
			const resolveDraftOperation = Effect.fn("PluginRuntimeResolver.resolveDraftOperation")(
				function* (input: {
					readonly userId: UserId;
					readonly pluginId: string;
					readonly revisionId: string;
					readonly operationSlug: string;
				}) {
					const { manifest } = yield* Cache.get(executableSections, input.revisionId);
					const operation = manifest.operations.find(({ slug }) => slug === input.operationSlug);
					const script = operation
						? yield* findRevisionScript(input.revisionId, operation.scriptSlug)
						: null;
					if (!operation || script?.metadata.kind !== "operation") {
						return null;
					}
					return { script, operation, configRevisionId: yield* draftConfigRevision(input) };
				},
			);
			/**
			 * The owner's workspace build of a plugin as a ready user plugin, or null unless `revisionId`
			 * is still the build of `draftRevision`.
			 */
			const findDraftPlugin = Effect.fn("PluginRuntimeResolver.findDraftPlugin")(function* (input: {
				readonly userId: UserId;
				readonly pluginId: string;
				readonly revisionId: string;
				readonly draftRevision: number;
			}) {
				const context = {
					draft: true as const,
					pluginId: PluginId.make(input.pluginId),
					pluginRevisionId: PluginRevisionId.make(input.revisionId),
				};
				const [row] = yield* database.run((db) =>
					db
						.select({ packageId: schema.plugin.packageId })
						.from(schema.plugin)
						.where(
							and(
								eq(schema.plugin.id, input.pluginId),
								isOwnDraftRevision(context, input.userId, input.draftRevision),
							),
						)
						.limit(1),
				);
				if (!row) {
					return null;
				}
				const sections = yield* Cache.get(executableSections, input.revisionId);
				const { section, ...artifact } = yield* Cache.get(clientSections, input.revisionId);
				const installation = yield* installations.findByUserAndPlugin(input.userId, input.pluginId);
				return {
					...sections,
					...artifact,
					scope: "user",
					health: "ready",
					id: input.pluginId,
					packageId: row.packageId,
					ownerUserId: input.userId,
					pluginConfigRevisionId: null,
					pluginRevisionId: input.revisionId,
					installationId: installation?.id ?? null,
					isHidden: installation?.isHidden ?? false,
					manifest: { ...sections.manifest, ...section },
				} satisfies DraftPlugin;
			});
			const findActiveScriptById = Effect.fn(function* (
				scriptId: SandboxScriptId,
				executingUserId: null | UserId,
			) {
				const revisionIds =
					executingUserId === null
						? []
						: (yield* catalogs.userPlugins(executingUserId)).flatMap(
								({ isExecutable, activeRevisionId }) => (isExecutable ? [activeRevisionId] : []),
							);
				const [row] = yield* executingUserId === null
					? database.run((db) =>
							db
								.select(storedScriptFields)
								.from(schema.sandboxScript)
								.innerJoin(
									schema.plugin,
									eq(schema.plugin.activeRevisionId, schema.sandboxScript.pluginRevisionId),
								)
								.where(and(eq(schema.sandboxScript.id, scriptId), activeSystemPlugin))
								.limit(1),
						)
					: database.run((db) =>
							db
								.select(storedScriptFields)
								.from(schema.sandboxScript)
								.where(
									and(
										eq(schema.sandboxScript.id, scriptId),
										inArray(schema.sandboxScript.pluginRevisionId, revisionIds),
									),
								)
								.limit(1),
						);
				return row ? { ...row, id: SandboxScriptId.make(row.id) } : null;
			});
			const resolveActivePluginCron = Effect.fn(function* (input: {
				pluginId: string;
				cronSlug: string;
			}) {
				const row = yield* findSystemManifestField(input.pluginId, "crons");
				const cron = row?.value.find(({ slug }) => slug === input.cronSlug);
				const script =
					row && cron ? yield* findRevisionScript(row.revisionId, cron.scriptSlug) : null;
				return cron && script ? { cron, script } : null;
			});
			const resolveActivePluginUserBootstrap = Effect.fn(function* (input: {
				pluginId: string;
				bootstrapSlug: string;
			}) {
				const row = yield* findSystemManifestField(input.pluginId, "userBootstrap");
				const bootstrap = row?.value.find(({ slug }) => slug === input.bootstrapSlug);
				if (!row || !bootstrap || !("scriptSlug" in bootstrap)) {
					return null;
				}
				const script = yield* findRevisionScript(row.revisionId, bootstrap.scriptSlug);
				return script ? { script, bootstrap } : null;
			});
			const listSystemCronSchedules = Effect.fn(function* () {
				const rows = yield* listSystemManifestField("crons");
				return byPackageAndSlug(
					rows.flatMap(({ value, pluginId, packageId }) =>
						value.map((cron) => ({ cron, pluginId, packageId })),
					),
					({ cron }) => cron.slug,
				);
			});
			const listSystemUserBootstraps = Effect.fn(function* () {
				const rows = yield* listSystemManifestField("userBootstrap");
				return byPackageAndSlug(
					rows.flatMap(({ value, pluginId, packageId }) =>
						value.map((bootstrap) => ({ pluginId, bootstrap, packageId })),
					),
					({ bootstrap }) => bootstrap.slug,
				);
			});
			const listPrivateCronSchedules = Effect.fn(function* () {
				const userPlugin = schema.userPlugin;
				const rows = yield* database.run((db) =>
					db
						.select({
							userId: userPlugin.userId,
							pluginId: userPlugin.pluginId,
							packageId: userPlugin.packageId,
							crons: schema.pluginRevision.crons,
							installationId: userPlugin.installationId,
						})
						.from(userPlugin)
						.innerJoin(
							schema.pluginRevision,
							eq(schema.pluginRevision.id, userPlugin.activeRevisionId),
						)
						.where(and(eq(userPlugin.scope, "user"), eq(userPlugin.isExecutable, true)))
						.orderBy(asc(userPlugin.userId), asc(userPlugin.packageId)),
				);
				return rows.flatMap(({ crons, userId, ...row }) =>
					crons.map((cron) => ({ ...row, cron, userId: UserId.make(userId) })),
				);
			});
			const resolvePrivatePluginCron = Effect.fn(function* (input: {
				cronSlug: string;
				installationId: string;
			}) {
				const userPlugin = schema.userPlugin;
				const [row] = yield* database.run((db) =>
					db
						.select({
							userId: userPlugin.userId,
							packageId: userPlugin.packageId,
							crons: schema.pluginRevision.crons,
							revisionId: userPlugin.activeRevisionId,
						})
						.from(userPlugin)
						.innerJoin(
							schema.pluginRevision,
							eq(schema.pluginRevision.id, userPlugin.activeRevisionId),
						)
						.where(
							and(
								eq(userPlugin.installationId, input.installationId),
								eq(userPlugin.scope, "user"),
								eq(userPlugin.isExecutable, true),
							),
						)
						.limit(1),
				);
				const cron = row?.crons.find(({ slug }) => slug === input.cronSlug);
				const script =
					row && cron ? yield* findRevisionScript(row.revisionId, cron.scriptSlug) : null;
				return row && cron && script
					? { cron, script, packageId: row.packageId, userId: UserId.make(row.userId) }
					: null;
			});
			const resolveInstallationBootstrap = Effect.fn(function* (installationId: string) {
				const state = yield* installations.findById(installationId);
				if (!state) {
					return null;
				}
				const [active] = yield* database.run((db) =>
					db
						.select({
							revisionId: schema.pluginRevision.id,
							activationId: schema.plugin.activationId,
							userBootstrap: schema.pluginRevision.userBootstrap,
							scope: sql<
								"user" | "system"
							>`case when ${schema.plugin.ownerId} is null then 'system' else 'user' end`,
						})
						.from(schema.plugin)
						.innerJoin(
							schema.pluginRevision,
							eq(schema.pluginRevision.id, schema.plugin.activeRevisionId),
						)
						.where(and(eq(schema.plugin.id, state.pluginId), eq(schema.plugin.status, "active")))
						.limit(1),
				);
				if (!active) {
					return null;
				}
				const entries = yield* Effect.forEach(active.userBootstrap, (entry) =>
					Effect.gen(function* () {
						if ("entities" in entry) {
							return { slug: entry.slug, entities: entry.entities };
						}
						const script = yield* findRevisionScript(active.revisionId, entry.scriptSlug);
						return { slug: entry.slug, scriptId: script?.id ?? null };
					}),
				);
				return {
					entries,
					health: state.health,
					pluginId: state.pluginId,
					pluginScope: active.scope,
					installedAt: state.createdAt,
					activationId: active.activationId,
					userId: UserId.make(state.userId),
				};
			});
			const resolveUserInstallationBootstraps = Effect.fn(
				"PluginRuntimeResolver.resolveUserInstallationBootstraps",
			)(function* (userId: UserId) {
				const rows = yield* database.run((db) =>
					db
						.select({
							activationId: schema.plugin.activationId,
							health: schema.pluginInstallation.health,
							pluginId: schema.pluginInstallation.pluginId,
							isHidden: schema.pluginInstallation.isHidden,
							installationId: schema.pluginInstallation.id,
							installedAt: schema.pluginInstallation.createdAt,
							userBootstrap: schema.pluginRevision.userBootstrap,
							scriptIds: sql<
								Record<string, string>
							>`coalesce((select jsonb_object_agg(s.slug, s.id) from ${schema.sandboxScript} s where s.plugin_revision_id = ${schema.pluginRevision.id} and s.slug in (select entry->>'scriptSlug' from jsonb_array_elements(${schema.pluginRevision.userBootstrap}) entry)), '{}'::jsonb)`,
						})
						.from(schema.pluginInstallation)
						.innerJoin(schema.plugin, eq(schema.plugin.id, schema.pluginInstallation.pluginId))
						.innerJoin(
							schema.pluginRevision,
							eq(schema.pluginRevision.id, schema.plugin.activeRevisionId),
						)
						.where(
							and(
								activeSystemPlugin,
								isNull(schema.pluginInstallation.uninstalledAt),
								eq(schema.pluginInstallation.userId, userId),
							),
						)
						.orderBy(asc(schema.pluginInstallation.sortOrder), asc(schema.plugin.packageId)),
				);
				return rows.map(
					({
						health,
						isHidden,
						pluginId,
						scriptIds,
						installedAt,
						activationId,
						userBootstrap,
						installationId,
					}) => ({
						health,
						isHidden,
						pluginId,
						installedAt,
						activationId,
						installationId,
						entries: userBootstrap.map((entry) => {
							if ("entities" in entry) {
								return { slug: entry.slug, entities: entry.entities };
							}
							const scriptId = scriptIds[entry.scriptSlug];
							return {
								slug: entry.slug,
								scriptId: scriptId ? SandboxScriptId.make(scriptId) : null,
							};
						}),
					}),
				);
			});
			const querySchemaProviders = Effect.fn(function* (userId: UserId, filter: SQL | undefined) {
				const rows = yield* database.run((db) =>
					db
						.select({
							id: userSandboxProvider.id,
							slug: userSandboxProvider.slug,
							name: userSandboxProvider.name,
							pluginId: userSandboxProvider.pluginId,
							createdAt: userSandboxProvider.createdAt,
							updatedAt: userSandboxProvider.updatedAt,
							pluginScope: userSandboxProvider.pluginScope,
							information: userSandboxProvider.information,
							rootEntitySchemaSlug: userSandboxProvider.rootEntitySchemaSlug,
						})
						.from(userSandboxProvider)
						.where(and(eq(userSandboxProvider.userId, userId), filter)),
				);
				return rows
					.map((row) => ({
						provider: { ...row, id: SandboxProviderId.make(row.id) },
						entitySchemaSlug: EntitySchemaSlug.make(row.rootEntitySchemaSlug),
					}))
					.sort(
						(left, right) =>
							compareCodeUnits(left.entitySchemaSlug, right.entitySchemaSlug) ||
							compareCodeUnits(left.provider.slug, right.provider.slug),
					);
			});
			const findProviderAvailableToUser = Effect.fn(function* (
				userId: UserId,
				id: SandboxProviderId,
			) {
				const [row] = yield* querySchemaProviders(userId, eq(userSandboxProvider.id, id));
				return row?.provider ?? null;
			});
			const findProviderAvailableToUserByReference = Effect.fn(function* (
				userId: UserId,
				reference: DeclarationReference,
			) {
				const pluginId = definitionOwnerPluginId(reference.owner);
				if (pluginId === null) {
					return null;
				}
				const [row] = yield* querySchemaProviders(
					userId,
					and(
						eq(userSandboxProvider.slug, reference.slug),
						eq(userSandboxProvider.pluginId, pluginId),
					),
				);
				return row?.provider ?? null;
			});
			const findActiveProvider = Effect.fn(function* (predicate: SQL | undefined) {
				const [row] = yield* database.run((db) =>
					db
						.select({
							id: schema.sandboxProvider.id,
							slug: schema.sandboxProvider.slug,
							name: schema.sandboxProvider.name,
							pluginId: schema.sandboxProvider.pluginId,
							createdAt: schema.sandboxProvider.createdAt,
							updatedAt: schema.sandboxProvider.updatedAt,
							information: schema.sandboxProvider.information,
							rootEntitySchemaSlug: schema.sandboxProvider.rootEntitySchemaSlug,
						})
						.from(schema.sandboxProvider)
						.innerJoin(schema.plugin, eq(schema.plugin.id, schema.sandboxProvider.pluginId))
						.innerJoin(
							schema.definitionProvider,
							and(
								eq(schema.definitionProvider.pluginRevisionId, schema.plugin.activeRevisionId),
								eq(schema.definitionProvider.slug, schema.sandboxProvider.slug),
							),
						)
						.innerJoin(
							schema.definitionEntitySchema,
							and(
								eq(schema.definitionEntitySchema.pluginRevisionId, schema.plugin.activeRevisionId),
								eq(schema.definitionEntitySchema.slug, schema.sandboxProvider.rootEntitySchemaSlug),
							),
						)
						.where(and(activeSystemPlugin, predicate))
						.orderBy(asc(schema.sandboxProvider.id))
						.limit(1),
				);
				return row ? { ...row, id: SandboxProviderId.make(row.id) } : null;
			});
			const findActiveProviderById = (id: SandboxProviderId) =>
				findActiveProvider(eq(schema.sandboxProvider.id, id));
			const findSchemaProviderByReference = Effect.fn(function* (reference: DeclarationReference) {
				const provider = yield* findActiveProvider(
					referenceWhere(schema.sandboxProvider, reference),
				);
				return provider
					? { provider, entitySchemaSlug: EntitySchemaSlug.make(provider.rootEntitySchemaSlug) }
					: null;
			});
			const findAuthorizedSchemaProviderById = Effect.fn(function* (input: {
				providerId: SandboxProviderId;
				entitySchema: EntitySchemaReference;
			}) {
				const provider = yield* findActiveProviderById(input.providerId);
				if (
					!provider ||
					input.entitySchema.owner.kind !== "plugin" ||
					provider.pluginId !== input.entitySchema.owner.pluginId
				) {
					return null;
				}
				const pluginId = input.entitySchema.owner.pluginId;
				const [owner] = yield* database.run((db) =>
					db
						.select({ id: schema.definitionEntitySchema.id })
						.from(schema.plugin)
						.innerJoin(
							schema.definitionEntitySchema,
							eq(schema.definitionEntitySchema.pluginRevisionId, schema.plugin.activeRevisionId),
						)
						.where(
							and(
								activeSystemPlugin,
								eq(schema.plugin.id, pluginId),
								eq(schema.definitionEntitySchema.slug, input.entitySchema.slug),
							),
						)
						.limit(1),
				);
				return owner ? { provider, entitySchemaSlug: input.entitySchema.slug } : null;
			});
			const resolveProviderOperation = (
				operation: PluginProviderOperation,
				userId: null | UserId,
				providerId: SandboxProviderId,
			) =>
				Effect.gen(function* () {
					const provider = userId
						? yield* findProviderAvailableToUser(userId, providerId)
						: yield* findActiveProviderById(providerId);
					if (!provider) {
						return yield* new UnsupportedProviderOperationError({
							operation,
							providerId,
							providerSlug: null,
							reason: "inactive_provider",
						});
					}
					const [definition] = yield* database.run((db) =>
						db
							.select({
								revisionId: schema.definitionProvider.pluginRevisionId,
								scriptSlug: schema.definitionProviderOperation.scriptSlug,
								optionsSchema: schema.definitionProviderOperation.optionsSchema,
								rootEntitySchemaSlug: schema.definitionProvider.rootEntitySchemaSlug,
							})
							.from(schema.plugin)
							.innerJoin(
								schema.definitionProvider,
								and(
									eq(schema.definitionProvider.pluginRevisionId, schema.plugin.activeRevisionId),
									eq(schema.definitionProvider.slug, provider.slug),
								),
							)
							.leftJoin(
								schema.definitionProviderOperation,
								and(
									eq(
										schema.definitionProviderOperation.pluginRevisionId,
										schema.definitionProvider.pluginRevisionId,
									),
									eq(
										schema.definitionProviderOperation.providerSlug,
										schema.definitionProvider.slug,
									),
									eq(schema.definitionProviderOperation.operation, operation),
								),
							)
							.where(eq(schema.plugin.id, provider.pluginId))
							.limit(1),
					);
					const scriptSlug = definition?.scriptSlug;
					const script =
						definition && scriptSlug
							? yield* findRevisionScript(definition.revisionId, scriptSlug)
							: null;
					if (
						definition?.rootEntitySchemaSlug !== provider.rootEntitySchemaSlug ||
						script?.metadata.kind !== "provider" ||
						script.providerId !== providerId ||
						script.pluginRevisionId !== definition.revisionId
					) {
						return yield* new UnsupportedProviderOperationError({
							operation,
							providerId,
							providerSlug: provider.slug,
							reason: scriptSlug ? "script_unavailable" : "unsupported_operation",
						});
					}
					return { ...script, optionsSchema: definition.optionsSchema };
				});
			const populatesEntitySchema = Effect.fn(function* (input: {
				readonly userId: null | UserId;
				readonly entitySchemaSlug: string;
				readonly provider: {
					readonly id: SandboxProviderId;
					readonly rootEntitySchemaSlug: string;
				};
			}) {
				if (input.provider.rootEntitySchemaSlug === input.entitySchemaSlug) {
					return true;
				}
				const related = yield* resolveProviderOperation(
					"related",
					input.userId,
					input.provider.id,
				).pipe(Effect.catchTag("UnsupportedProviderOperationError", () => Effect.succeed(null)));
				return related?.metadata.relatedInputs?.[input.entitySchemaSlug] !== undefined;
			});
			const resolveConfigKeyLabels = Effect.fn(function* (
				pluginRevisionId: null | string,
				keys: ReadonlyArray<string>,
			) {
				const [row] =
					pluginRevisionId === null
						? []
						: yield* database.run((db) =>
								db
									.select({
										pluginId: schema.pluginRevision.pluginId,
										configSchema: schema.pluginRevision.configSchema,
									})
									.from(schema.pluginRevision)
									.where(eq(schema.pluginRevision.id, pluginRevisionId))
									.limit(1),
							);
				const labels = row && stampPropertySchema(row.pluginId, row.configSchema).fields;
				return keys.map((key) => labels?.[key]?.label ?? key);
			});
			const systemOperation = (operation: PluginProviderOperation) => (id: SandboxProviderId) =>
				resolveProviderOperation(operation, null, id);
			const userOperation =
				(operation: PluginProviderOperation) => (userId: UserId, id: SandboxProviderId) =>
					resolveProviderOperation(operation, userId, id);
			return {
				lockCatalog,
				findDraftPlugin,
				findRevisionScript,
				resolveUserPackage,
				draftConfigRevision,
				findActiveScriptById,
				populatesEntitySchema,
				resolveDraftOperation,
				findActiveProviderById,
				resolveConfigKeyLabels,
				resolveActivePluginCron,
				listSystemCronSchedules,
				listPrivateCronSchedules,
				listSystemUserBootstraps,
				resolvePrivatePluginCron,
				findPluginAvailableToUser,
				findScriptAvailableToUser,
				listPluginsAvailableToUser,
				findScriptInAvailablePlugin,
				findProviderAvailableToUser,
				findOperationAvailableToUser,
				resolveInstallationBootstrap,
				listOperationsAvailableToUser,
				findSchemaProviderByReference,
				resolveActivePluginUserBootstrap,
				findAuthorizedSchemaProviderById,
				findWorkflowScriptAvailableToUser,
				resolveUserInstallationBootstraps,
				findWorkflowScriptInAvailablePlugin,
				findProviderAvailableToUserByReference,
				resolvePluginConfigContext: configs.read,
				findKernelScript: repository.findKernelScript,
				resolveAssetScript: systemOperation("assets"),
				resolveSearchScript: systemOperation("search"),
				resolveUserAssetScript: userOperation("assets"),
				resolveDetailsScript: systemOperation("details"),
				resolveResolveScript: systemOperation("resolve"),
				resolveUserSearchScript: userOperation("search"),
				revisionCatalogs: repository.listRevisionCatalogs,
				resolveUserDetailsScript: userOperation("details"),
				resolveUserResolveScript: userOperation("resolve"),
				resolveTranslateScript: systemOperation("translate"),
				resolveUserTranslateScript: userOperation("translate"),
				resolveSearchOptionsScript: systemOperation("search-options"),
				resolveUserSearchOptionsScript: userOperation("search-options"),
				findDetailsScript: (id: SandboxProviderId) =>
					systemOperation("details")(id).pipe(
						Effect.catchTag("UnsupportedProviderOperationError", () => Effect.succeed(null)),
					),
				isSystemProviderAvailableToUser: Effect.fn(function* (
					userId: UserId,
					id: SandboxProviderId,
				) {
					const row = yield* findProviderAvailableToUser(userId, id);
					return row?.pluginScope === "system";
				}),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(Layer.merge(DefinitionCatalog.layer, PluginIngestionFence.layer)),
	);
}

export const PluginRuntimeResolverLive = PluginRuntimeResolver.layer.pipe(
	Layer.provideMerge(
		Layer.mergeAll(
			PluginInstallationRepository.layer,
			PluginRepository.layer,
			PluginConfigRevisions.layer,
		),
	),
);
