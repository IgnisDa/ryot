import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import type { AuthoredPropertySchema } from "@ryot-io/contract/modules/plugins/manifest-text";
import type { PluginIntegrationProvider } from "@ryot-io/contract/modules/plugins/manifest/integrations";
import { providerOperationScriptSlug } from "@ryot-io/contract/modules/plugins/provider-inputs";
import { identityTupleKey } from "@ryot-io/contract/modules/plugins/references";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import type { DefinitionSnapshot } from "@ryot-io/definitions/snapshot";
import * as fitnessPluginIdentity from "@ryot-io/fitness-plugin/shared/plugin-identity";
import { DefinitionRepository } from "@ryot-io/kernel-backend/modules/definitions/repository";
import { PluginRepository } from "@ryot-io/kernel-backend/modules/plugins/packages/repository";
import { DatabaseSession } from "@ryot-io/kernel-backend/platform/db/session";
import * as schema from "@ryot-io/kernel-backend/schema/tables/combined";
import * as mediaPluginIdentity from "@ryot-io/media-plugin/shared/plugin-identity";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { Effect } from "effect";

import { quoteSqlString, withReservedConnection } from "./shared";

export type QualifiedSchema = { slug: string; pluginId: null | string };

type ResolvedIntegrationProvider = PluginIntegrationProvider;

type LegacyPackageResolution = {
	mediaPluginId: string;
	fitnessPluginId: string;
	providers: Map<string, string>;
	installations: Map<string, string>;
	scripts: Map<string, { slug: string }>;
	savedViews: Map<string, QualifiedSchema>;
	eventSchemas: Map<string, QualifiedSchema>;
	entitySchemas: Map<string, QualifiedSchema>;
	mediaUserSettingsSchema: AuthoredPropertySchema;
	fitnessUserSettingsSchema: AuthoredPropertySchema;
	relationshipSchemas: Map<string, QualifiedSchema>;
	integrationProviders: Map<string, ResolvedIntegrationProvider>;
};

const qualifiedKey = (pluginId: null | string, slug: string) => identityTupleKey(pluginId, slug);
const eventKey = (pluginId: null | string, entitySchemaSlug: string, slug: string) =>
	identityTupleKey(pluginId, entitySchemaSlug, slug);
const installationKey = (userId: string, pluginId: string) => identityTupleKey(userId, pluginId);

type ActivePackage = {
	id: string;
	packageId: string;
	revisionId: string;
	manifest: PluginManifest;
	configRevisionId: null | string;
};

const requireSystemPlugin = Effect.fn(function* (
	name: "Media" | "Fitness",
	packageId: PluginPackageId,
) {
	const plugin = yield* (yield* PluginRepository).findActiveSystemPluginByPackageId(packageId);
	if (!plugin) {
		throw new Error(
			`Legacy bootstrap: no active trusted system ${name} plugin has package identity "${packageId}", and the migration needs it to resolve legacy data. Use a build that includes this package, then start the server again.`,
		);
	}
	return plugin;
});

const addUnique = <Value>(map: Map<string, Value>, key: string, value: Value, kind: string) => {
	if (map.has(key)) {
		throw new Error(
			`Legacy bootstrap: two active ${kind} definitions both claim "${key}", and the migration maps legacy data by that key, so it cannot choose between them. Use a build without duplicate ${kind} definitions, then start the server again.`,
		);
	}
	map.set(key, value);
};

const buildSchemaMaps = (definitions: DefinitionSnapshot) => {
	const entitySchemas = new Map<string, QualifiedSchema>();
	const eventSchemas = new Map<string, QualifiedSchema>();
	const relationshipSchemas = new Map<string, QualifiedSchema>();
	const savedViews = new Map<string, QualifiedSchema>();

	for (const definition of Object.values(definitions.entitySchemas)) {
		const qualified = { slug: definition.slug, pluginId: definition.pluginId ?? null };
		addUnique(
			entitySchemas,
			qualifiedKey(qualified.pluginId, qualified.slug),
			qualified,
			"entity schema",
		);
		for (const event of Object.values(definition.eventSchemas)) {
			const eventPluginId = event.pluginId ?? null;
			addUnique(
				eventSchemas,
				eventKey(eventPluginId, definition.slug, event.slug),
				{ slug: event.slug, pluginId: eventPluginId },
				"event schema",
			);
		}
	}
	for (const definition of Object.values(definitions.relationshipSchemas)) {
		const qualified = { slug: definition.slug, pluginId: definition.pluginId ?? null };
		addUnique(
			relationshipSchemas,
			qualifiedKey(qualified.pluginId, qualified.slug),
			qualified,
			"relationship schema",
		);
	}
	for (const definition of Object.values(definitions.savedViews)) {
		const qualified = { slug: definition.slug, pluginId: definition.pluginId ?? null };
		addUnique(
			savedViews,
			qualifiedKey(qualified.pluginId, qualified.slug),
			qualified,
			"saved view",
		);
	}

	return { savedViews, eventSchemas, entitySchemas, relationshipSchemas };
};

export const buildLegacyPackageResolution = Effect.fn("buildLegacyPackageResolution")(function* (
	userIds: ReadonlyArray<string>,
) {
	const session = yield* DatabaseSession;
	const definitions = yield* (yield* DefinitionRepository).getGlobalSnapshot;
	const media = yield* requireSystemPlugin(
		"Media",
		PluginPackageId.make(mediaPluginIdentity.PLUGIN_PACKAGE_ID),
	);
	const fitness = yield* requireSystemPlugin(
		"Fitness",
		PluginPackageId.make(fitnessPluginIdentity.PLUGIN_PACKAGE_ID),
	);
	const pluginIds = [media.id, fitness.id];

	const persistedPlugins = yield* session.run((database) =>
		database
			.select({
				id: schema.plugin.id,
				packageId: schema.plugin.packageId,
				revisionId: schema.pluginRevision.id,
				manifest: schema.pluginRevision.manifest,
				configRevisionId: schema.plugin.environmentConfigRevisionId,
			})
			.from(schema.plugin)
			.innerJoin(
				schema.pluginRevision,
				and(
					eq(schema.pluginRevision.id, schema.plugin.activeRevisionId),
					eq(schema.pluginRevision.pluginId, schema.plugin.id),
				),
			)
			.where(
				and(
					inArray(schema.plugin.id, pluginIds),
					isNull(schema.plugin.ownerId),
					eq(schema.plugin.status, "active"),
				),
			),
	);
	const activePackages = new Map<string, ActivePackage>();
	for (const expected of [media, fitness]) {
		const matches = persistedPlugins.filter(
			(plugin) => plugin.id === expected.id && plugin.packageId === expected.packageId,
		);
		if (matches.length !== 1) {
			throw new Error(
				`Legacy bootstrap: the loaded "${expected.packageId}" system plugin does not match exactly one active plugin row in this database. Plugin rows and loaded plugins must agree before legacy data can be attributed to them. Use a build whose plugin set matches this database, or start from an empty database.`,
			);
		}
		const match = matches[0];
		if (!match) {
			throw new Error(`Expected one active revision for system plugin "${expected.packageId}"`);
		}
		activePackages.set(expected.id, match);
	}
	const activeMedia = activePackages.get(media.id);
	const activeFitness = activePackages.get(fitness.id);
	if (!activeMedia || !activeFitness) {
		throw new Error("Expected active persisted revisions for the media and fitness plugins");
	}
	if (!activeMedia.manifest.userSettingsSchema) {
		throw new Error(
			"Legacy bootstrap: the active Media revision has no user settings schema, so NSFW preferences cannot migrate. Use a build with the Media user settings schema, then start again.",
		);
	}
	if (!activeFitness.manifest.userSettingsSchema) {
		throw new Error(
			"Legacy bootstrap: the active Fitness revision has no user settings schema, so fitness preferences cannot migrate. Use a build with the Fitness user settings schema, then start again.",
		);
	}
	const resolvedEnvironmentConfigs = [activeMedia, activeFitness].map((plugin) => {
		if (!plugin.configRevisionId) {
			throw new Error(
				`Legacy bootstrap: no resolved environment configuration for plugin "${plugin.id}". System plugin ingestion must complete before legacy data migration; keep the dump and report this startup-order defect.`,
			);
		}
		return { pluginId: plugin.id, configRevisionId: plugin.configRevisionId };
	});
	const activeConfigStates = yield* Effect.forEach(
		resolvedEnvironmentConfigs,
		({ pluginId, configRevisionId }) =>
			session
				.run((database) =>
					database
						.select({
							ownerUserId: schema.pluginConfigRevision.ownerUserId,
							encryptionKeyId: schema.pluginConfigRevision.encryptionKeyId,
							payloadPrunedAt: schema.pluginConfigRevision.payloadPrunedAt,
							encryptedPayload: schema.pluginConfigRevision.encryptedPayload,
							pluginRevisionId: schema.pluginConfigRevision.pluginRevisionId,
							pluginInstallationId: schema.pluginConfigRevision.pluginInstallationId,
						})
						.from(schema.pluginConfigRevision)
						.where(eq(schema.pluginConfigRevision.id, configRevisionId)),
				)
				.pipe(Effect.map((rows) => rows.map((row) => ({ ...row, pluginId })))),
	).pipe(Effect.map((groups) => groups.flat()));
	const encryptionKeys = yield* session.run((database) =>
		database
			.select({ id: schema.pluginConfigEncryptionKey.id })
			.from(schema.pluginConfigEncryptionKey),
	);
	if (encryptionKeys.length !== 1) {
		throw new Error(
			`Legacy bootstrap: expected the database-backed plugin configuration encryption key initialized by system plugin ingestion, but found ${encryptionKeys.length}. System plugin ingestion must complete before legacy data migration; keep the dump and report this startup-order defect.`,
		);
	}
	for (const plugin of [activeMedia, activeFitness]) {
		const matches = activeConfigStates.filter(({ pluginId }) => pluginId === plugin.id);
		const state = matches[0];
		if (
			matches.length !== 1 ||
			state?.ownerUserId !== null ||
			state.pluginInstallationId !== null ||
			state.pluginRevisionId !== plugin.revisionId ||
			state.encryptedPayload === null ||
			state.payloadPrunedAt !== null ||
			state.encryptionKeyId !== encryptionKeys[0]?.id
		) {
			throw new Error(
				`Legacy bootstrap: the active "${plugin.packageId}" revision does not have exactly one active encrypted environment configuration backed by the database singleton key. System plugin ingestion must establish matching package and configuration revisions before legacy data migration; keep the dump and report this startup-order defect.`,
			);
		}
	}

	if (userIds.length > 0) {
		const pluginValues = [media, fitness]
			.map((plugin) => `(${quoteSqlString(plugin.id)})`)
			.join(", ");
		yield* withReservedConnection((connection) =>
			connection.executeRaw(
				`INSERT INTO "plugin_installation" ("id", "user_id", "plugin_id", "active_config_revision_id", "health")
				SELECT md5('legacy-plugin-installation:' || legacy_user.id || ':' || packages.plugin_id),
				legacy_user.id, packages.plugin_id, NULL, 'ready'
				FROM "old_user" legacy_user
				CROSS JOIN (VALUES ${pluginValues}) packages(plugin_id)
				ON CONFLICT ("user_id", "plugin_id") DO NOTHING;`,
				[],
			),
		);
	}

	const persistedProviders = yield* session.run((database) =>
		database
			.select({
				id: schema.sandboxProvider.id,
				slug: schema.sandboxProvider.slug,
				pluginId: schema.sandboxProvider.pluginId,
			})
			.from(schema.sandboxProvider)
			.where(inArray(schema.sandboxProvider.pluginId, pluginIds)),
	);
	const persistedScripts = yield* session.run((database) =>
		database
			.select({
				slug: schema.sandboxScript.slug,
				pluginRevisionId: schema.sandboxScript.pluginRevisionId,
			})
			.from(schema.sandboxScript)
			.where(
				inArray(schema.sandboxScript.pluginRevisionId, [
					activeMedia.revisionId,
					activeFitness.revisionId,
				]),
			),
	);
	const providers = new Map<string, string>();
	for (const plugin of [activeMedia, activeFitness]) {
		const declared = new Set(plugin.manifest.providers.map(({ slug }) => slug));
		for (const provider of persistedProviders.filter(({ pluginId }) => pluginId === plugin.id)) {
			if (declared.has(provider.slug)) {
				addUnique(providers, qualifiedKey(plugin.id, provider.slug), provider.id, "provider");
			}
		}
	}

	const installations = new Map<string, string>();
	if (userIds.length > 0) {
		const rows = yield* session.run((database) =>
			database
				.select({
					id: schema.pluginInstallation.id,
					userId: schema.pluginInstallation.userId,
					health: schema.pluginInstallation.health,
					pluginId: schema.pluginInstallation.pluginId,
					isHidden: schema.pluginInstallation.isHidden,
					uninstalledAt: schema.pluginInstallation.uninstalledAt,
					activeConfigRevisionId: schema.pluginInstallation.activeConfigRevisionId,
				})
				.from(schema.pluginInstallation)
				.where(
					and(
						inArray(schema.pluginInstallation.userId, [...userIds]),
						inArray(schema.pluginInstallation.pluginId, pluginIds),
					),
				),
		);
		for (const row of rows) {
			const expectedId = new Bun.CryptoHasher("md5")
				.update(`legacy-plugin-installation:${row.userId}:${row.pluginId}`)
				.digest("hex");
			if (
				row.health !== "ready" ||
				row.isHidden ||
				row.uninstalledAt !== null ||
				row.activeConfigRevisionId !== null ||
				row.id !== expectedId
			) {
				throw new Error(
					`Legacy bootstrap: the plugin installation for ${row.userId}/${row.pluginId} is not the deterministic ready installation this migration creates, so reusing it could attach legacy data to the wrong installation. This database was partly migrated by a different build; restore the V1 dump and start again.`,
				);
			}
			addUnique(installations, installationKey(row.userId, row.pluginId), row.id, "installation");
		}
		for (const userId of userIds) {
			for (const pluginId of pluginIds) {
				if (!installations.has(installationKey(userId, pluginId))) {
					throw new Error(
						`Legacy bootstrap: no ready installation of "${pluginId}" exists for user ${userId} after this migration created them, so that user's legacy data has nothing to attach to. This is a defect in this migration rather than in the legacy data. Keep the dump and report it; retrying will not change the result.`,
					);
				}
			}
		}
	}

	const integrationProviders = new Map<string, ResolvedIntegrationProvider>();
	const scripts = new Map<string, { slug: string }>();
	for (const plugin of [activeMedia, activeFitness]) {
		for (const provider of plugin.manifest.integrationProviders) {
			addUnique(
				integrationProviders,
				qualifiedKey(plugin.id, provider.slug),
				provider,
				"integration provider",
			);
		}
		const storedSlugs = plugin.manifest.scripts.flatMap((script) =>
			script.kind === "provider"
				? script.providerOperations.map((operation) =>
						providerOperationScriptSlug(script.slug, operation),
					)
				: [script.slug],
		);
		for (const slug of storedSlugs) {
			const matches = persistedScripts.filter(
				(row) => row.pluginRevisionId === plugin.revisionId && row.slug === slug,
			);
			if (matches.length !== 1) {
				throw new Error(
					`Legacy bootstrap: expected one stored script matching active revision "${plugin.id}/${plugin.revisionId}/${slug}" but found ${matches.length}. Persistent integration claims are keyed by script identity and would be written under the wrong key. Let system plugin ingestion finish, or use the build that activated this revision, then start the server again.`,
				);
			}
			const match = matches[0];
			if (!match) {
				throw new Error(
					`Legacy bootstrap: no stored script matches active revision "${plugin.id}/${plugin.revisionId}/${slug}", so persistent integration claims would be written under the wrong key. Let system plugin ingestion finish, or use the build that activated this revision, then start the server again.`,
				);
			}
			addUnique(scripts, qualifiedKey(plugin.id, slug), { slug }, "script");
		}
	}

	return {
		...buildSchemaMaps(definitions),
		scripts,
		providers,
		installations,
		integrationProviders,
		mediaPluginId: media.id,
		fitnessPluginId: fitness.id,
		mediaUserSettingsSchema: activeMedia.manifest.userSettingsSchema,
		fitnessUserSettingsSchema: activeFitness.manifest.userSettingsSchema,
	} satisfies LegacyPackageResolution;
});

export const resolveEntityMigrationTargets = <
	T extends { source: string; entitySchemaSlug: string; providerSlug: null | string },
>(
	targets: readonly T[],
	resolution: LegacyPackageResolution,
	pluginId: string,
) =>
	targets.map((target) => {
		const entitySchema = requireSchema(
			resolution.entitySchemas,
			pluginId,
			target.entitySchemaSlug,
			"entity schema",
		);
		const providerId =
			target.providerSlug === null
				? null
				: requireMapped(resolution.providers, pluginId, target.providerSlug, "provider");
		return {
			...target,
			providerId,
			entitySchemaSlug: entitySchema.slug,
			entitySchemaPluginId: entitySchema.pluginId,
		};
	});

export const resolveRelationshipMigrationTargets = (input: {
	pluginId: string;
	resolution: LegacyPackageResolution;
	lotToEntitySchemaSlug: Map<string, string>;
	sourceEntitySchemaSlug: "person" | "company";
}) => {
	const targets = [];
	for (const [lot, targetEntitySchemaSlug] of input.lotToEntitySchemaSlug.entries()) {
		const slug = `${input.sourceEntitySchemaSlug}-to-${targetEntitySchemaSlug}`;
		const relationshipSchema = requireSchema(
			input.resolution.relationshipSchemas,
			input.pluginId,
			slug,
			"relationship schema",
		);
		targets.push({
			lot,
			relationshipSchemaSlug: relationshipSchema.slug,
			relationshipSchemaPluginId: relationshipSchema.pluginId,
		});
	}
	return targets;
};

export const requireMapped = <T>(
	map: Map<string, T>,
	pluginId: string,
	slug: string,
	kind: string,
) => {
	const value = map.get(qualifiedKey(pluginId, slug));
	if (value === undefined) {
		throw new Error(
			`Legacy bootstrap: this build has no active ${kind} "${pluginId}/${slug}", but the legacy data references it, so migrating without it would drop that data. Use a build whose ${kind} set covers this legacy data, then start the server again.`,
		);
	}
	return value;
};

export const requireSchema = (
	map: Map<string, QualifiedSchema>,
	pluginId: null | string,
	slug: string,
	kind: string,
) => {
	const value = map.get(qualifiedKey(pluginId, slug));
	if (value === undefined) {
		throw new Error(
			`Legacy bootstrap: this build has no active ${kind} "${pluginId ?? "kernel"}/${slug}", but the legacy data references it, so migrating without it would drop that data. Use a build whose ${kind} set covers this legacy data, then start the server again.`,
		);
	}
	return value;
};

export const requireEventSchema = (
	resolution: LegacyPackageResolution,
	pluginId: null | string,
	entitySchemaSlug: string,
	slug: string,
) => {
	const value = resolution.eventSchemas.get(eventKey(pluginId, entitySchemaSlug, slug));
	if (!value) {
		throw new Error(
			`Legacy bootstrap: this build has no active event schema "${pluginId ?? "kernel"}/${entitySchemaSlug}/${slug}", but the legacy data references it, so migrating without it would drop that data. Use a build whose event schema set covers this legacy data, then start the server again.`,
		);
	}
	return value;
};

export const requireInstallation = (
	resolution: LegacyPackageResolution,
	userId: string,
	pluginId: string,
) => {
	const value = resolution.installations.get(installationKey(userId, pluginId));
	if (!value) {
		throw new Error(
			`Legacy bootstrap: no ready installation of "${pluginId}" exists for user ${userId}, so that user's legacy data has nothing to attach to. This is a defect in this migration rather than in the legacy data. Keep the dump and report it; retrying will not change the result.`,
		);
	}
	return value;
};

export const buildUniqueLotEntitySchemaSlugMap = (
	targets: readonly { lot: string; entitySchemaSlug: string }[],
) => {
	const values = new Map<string, string>();
	for (const target of targets) {
		const existing = values.get(target.lot);
		if (existing !== undefined && existing !== target.entitySchemaSlug) {
			throw new Error(
				`Legacy bootstrap: legacy lot "${target.lot}" maps to two different entity schemas ("${existing}" and "${target.entitySchemaSlug}"), so rows of that lot would land in different schemas depending on ordering. This is a defect in this migration's target tables rather than in the legacy data.`,
			);
		}
		values.set(target.lot, target.entitySchemaSlug);
	}
	return values;
};
