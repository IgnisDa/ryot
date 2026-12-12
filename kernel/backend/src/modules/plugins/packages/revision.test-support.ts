import { BunCrypto } from "@effect/platform-bun";
import type { PluginClientEntry, PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { UserId } from "@ryot-io/contract/schema/brands";
import type { Entitlement } from "@ryot-io/contract/schema/entitlement";
import { fixtureManifest, manifestCatalogs, testPluginPackageId } from "@ryot-io/contract/testing";
import { clientArtifactMetadata, clientDeclarationHash } from "@ryot-io/plugin-client-contract";
import { assert } from "@ryot-io/testing/assert";
import { randomUuid } from "@ryot-io/testing/random";
import { eq, sql } from "drizzle-orm";
import { Effect, Layer, Redacted } from "effect";

import { DefinitionCatalog } from "#modules/definitions/catalog";
import { DefinitionRepository } from "#modules/definitions/repository";
import { ClientArtifactsRepository } from "#modules/pages/bundles/repository";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { SandboxWorkflowReferenceRepository } from "#modules/scripts/registry/workflow-references";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { applyBaselineMigration, baselineMigrationStatements } from "#testing/baseline-migration";
import { testDatabaseUrl } from "#testing/database";
import { makeAppConfigLayer, makeConfigProviderLayer } from "#testing/effect";

import { PluginRuntimeResolver } from "../catalog/runtime-resolver";
import { PluginConfigEncryptionKey } from "../configuration/encryption-key";
import { PluginConfigRevisions } from "../configuration/revisions";
import { PluginHomeSavedViewReferences } from "../installations/home-saved-view-references";
import { PluginInstallationRepository } from "../installations/repository";
import { fixturePluginSource, recordedAsBuilt } from "../source.test-support";
import { PluginIngestionFence } from "./ingestion-fence";
import { pluginContentHash, storedPluginScripts } from "./pipeline";
import { PluginRepository } from "./repository";
import type { NormalizedPlugin } from "./types";

export const revisionDatabaseLayer = Layer.unwrap(
	Effect.gen(function* () {
		const name = `revision_test_${(yield* randomUuid).replaceAll("-", "")}`;
		const databaseUrl = new URL(yield* testDatabaseUrl);
		const options = databaseUrl.searchParams.get("options");
		databaseUrl.searchParams.set(
			"options",
			`${options ? `${options} ` : ""}-c search_path=${name},public`,
		);
		const config = makeAppConfigLayer({ database: { url: Redacted.make(databaseUrl.href) } });
		const dependencies = Layer.mergeAll(
			ClientArtifactsRepository.layer,
			DefinitionCatalog.layer,
			DefinitionRepository.layer,
			PluginInstallationRepository.layer,
			PluginConfigRevisions.layer,
			PluginConfigEncryptionKey.layer,
			SandboxRepository.layer,
			SandboxWorkflowReferenceRepository.layer,
		);
		const repositoryLayer = PluginRepository.layer.pipe(Layer.provide(dependencies));
		const services = Layer.mergeAll(
			dependencies,
			repositoryLayer,
			PluginIngestionFence.layer,
			PluginHomeSavedViewReferences.layer,
			PluginRuntimeResolver.layer.pipe(Layer.provide(Layer.merge(repositoryLayer, dependencies))),
		).pipe(Layer.provideMerge(DatabaseSession.layer), Layer.provide(config));
		const schemaLayer = Layer.effectDiscard(
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const statements = yield* baselineMigrationStatements();
				yield* Effect.acquireRelease(
					session.run((db) => db.execute(sql`create schema ${sql.identifier(name)}`)),
					() =>
						session
							.run((db) => db.execute(sql`drop schema ${sql.identifier(name)} cascade`))
							.pipe(Effect.orDie),
				);
				yield* session.transaction(
					session.run((transaction) =>
						Effect.gen(function* () {
							yield* applyBaselineMigration(statements, (statement) =>
								transaction.execute(sql.raw(statement)),
							);
							yield* transaction.insert(tables.user).values([
								{ id: "owner", name: "Owner", email: "owner@example.test" },
								{ id: "recipient", name: "Recipient", email: "recipient@example.test" },
							]);
						}),
					),
				);
			}),
		);
		return schemaLayer.pipe(
			Layer.provideMerge(services),
			Layer.provideMerge(makeConfigProviderLayer()),
		);
	}),
).pipe(Layer.provideMerge(BunCrypto.layerSecureRandom));

export const revisionPackage = (
	slug = "fixture",
	version = "v1",
	entitySlug = `${slug}-entity`,
	packageId = testPluginPackageId(),
): NormalizedPlugin => {
	const fixture = fixtureManifest(packageId);
	const entity = fixture.entitySchemas[0];
	assert(entity);
	const common = {
		runtimeImports: [],
		capabilities: [] as const,
		oauthConnectionFields: [] as const,
		executableDependencies: [] as const,
		requiredPluginConfigKeys: [] as const,
		optionalPluginConfigKeys: [] as const,
	};
	const manifest: PluginManifest = {
		...fixture,
		metadata: { ...fixture.metadata, version },
		entitySchemas: [{ ...entity, slug: entitySlug }],
		workflows: [{ slug: `${slug}-flow`, scriptSlug: `${slug}.workflow` }],
		providers: [
			{
				slug: `${slug}-provider`,
				name: { key: "test.provider" },
				rootEntitySchemaSlug: entitySlug,
				information: { source: "fixture" },
			},
		],
		configSchema: {
			unknownKeys: "strict",
			fields: {
				token: {
					secret: true,
					type: "string",
					label: { key: "test.token" },
					description: "Private token",
				},
			},
		},
		relationshipSchemas: [
			{
				slug: `${slug}-link`,
				name: { key: "test.link" },
				propertiesSchema: { fields: {} },
				sourceEntitySchemaSlug: entitySlug,
				targetEntitySchemaSlug: entitySlug,
			},
		],
		signalSchemas: [
			{
				slug: `${slug}.signal`,
				catalogState: "active",
				name: { key: "test.signal" },
				propertiesSchema: { fields: {} },
				audiencePolicy: { kind: "actor" },
				notificationHookSlug: `${slug}.notify`,
			},
		],
		hooks: [
			{
				name: "Notify",
				stage: "after",
				slug: `${slug}.notify`,
				scriptSlug: `${slug}.automation`,
				targets: [
					{
						operation: "emit",
						resource: "signal",
						owner: { kind: "self" },
						signalSchemaSlug: `${slug}.signal`,
					},
				],
			},
		],
		scripts: [
			{
				...common,
				kind: "automation",
				name: "Automation",
				slug: `${slug}.automation`,
				automationType: "automation",
				entry: "backend/automation.sandbox.ts",
				inputProjection: {
					providerEntityImport: true,
					signal: { properties: [] },
					event: { properties: [], compareProperties: [] },
					entity: { properties: [], compareProperties: [], parentEntityProperties: [] },
					relationship: { properties: [], compareProperties: [], parentEntityProperties: [] },
				},
			},
			{
				...common,
				kind: "provider",
				name: `${slug}-provider`,
				slug: `${slug}-provider`,
				searchOptionsSchema: { fields: {} },
				entry: "backend/provider.sandbox.ts",
				providerOperations: ["details", "search"],
			},
			{
				...common,
				kind: "workflow",
				name: "Workflow",
				slug: `${slug}.workflow`,
				entry: "backend/workflow.sandbox.ts",
			},
			{
				...common,
				name: "Task",
				kind: "operation",
				slug: `${slug}.task`,
				entry: "backend/task.sandbox.ts",
			},
		],
	};
	return {
		manifest,
		recordedManifest: manifest,
		source: fixturePluginSource,
		contentHash: `${slug}-${version}`,
		catalogs: manifestCatalogs(manifest),
		scripts: revisionScripts(manifest, version),
	};
};

/** Gives a revision package a client and a compiled `module.js` artifact for it. */
export const revisionClientPackage = (
	value: NormalizedPlugin,
	client: PluginClientEntry,
	sections: Pick<PluginManifest, "queries" | "dependencies"> = {},
) => {
	const files = [
		{
			staticImports: [],
			name: "module.js",
			contentType: "text/javascript; charset=utf-8",
			contents: new TextEncoder().encode(value.contentHash),
		},
	];
	const manifest = { ...value.manifest, ...sections, client };
	return {
		...value,
		manifest,
		recordedManifest: manifest,
		compiledClient: {
			...clientArtifactMetadata(value.manifest.metadata.packageId, files, {
				imports: [],
				clientDeclarationHash: clientDeclarationHash(client),
			}),
			files,
		},
	};
};

export const revisionScripts = (
	manifest: PluginManifest,
	version: string,
	contentHash = (slug: string) => `${slug}-${version}`,
) =>
	manifest.scripts.flatMap((declared) =>
		storedPluginScripts(declared).map((stored) => ({
			compiledFormat: 1,
			slug: stored.slug,
			name: declared.name,
			entry: declared.entry,
			compiledCode: version,
			metadata: stored.metadata,
			contentHash: contentHash(stored.slug),
		})),
	);

export const revisionCompiledScripts = (manifest: PluginManifest, version: string) =>
	manifest.scripts.flatMap((declared) =>
		storedPluginScripts(declared).map(({ operation }) =>
			Object.assign({ javascript: version, entry: declared.entry }, operation ? { operation } : {}),
		),
	);

export const installRevisionPackage = Effect.fn(function* (
	packageValue: NormalizedPlugin,
	owner: null | UserId = null,
) {
	const session = yield* DatabaseSession;
	const plugins = yield* PluginRepository;
	const installations = yield* PluginInstallationRepository;
	return yield* session.transaction(
		Effect.gen(function* () {
			yield* plugins.lockIngestion();
			const pluginId = yield* plugins.persist(
				recordedAsBuilt(packageValue),
				owner ? { scope: "user", ownerId: owner } : { ownerId: null, scope: "system" },
			);
			const installation = yield* installations.upsertState({
				pluginId,
				config: {},
				sortOrder: 0,
				health: "ready",
				isHidden: false,
				userId: owner ?? UserId.make("owner"),
			});
			assert(installation);
			const [plugin] = yield* (yield* DatabaseSession).run((db) =>
				db.select().from(tables.plugin).where(eq(tables.plugin.id, pluginId)),
			);
			assert(plugin?.activeRevisionId);
			if (!owner) {
				yield* plugins.resolveEnvironmentConfigs();
			}
			return { pluginId, installation, revisionId: plugin.activeRevisionId };
		}),
	);
});

const oauthConnectionField = (key: string) => ({
	label: { key },
	type: "string" as const,
	description: "Linked account",
	format: { provider: "account", kind: "oauth-connection" as const },
});

export const oauthRevisionPackage = (
	slug: string,
	integrationProviderSlug: string,
	options: {
		readonly pkce?: "S256" | "none";
		readonly entitlement?: Entitlement;
		readonly accessTokenLifetimeSeconds?: number;
	} = {},
) => {
	const plugin = revisionPackage(slug, "v1");
	const manifest = {
		...plugin.manifest,
		httpOrigins: ["https://accounts.example.test"],
		configSchema: {
			unknownKeys: "strict" as const,
			fields: {
				clientId: {
					type: "string" as const,
					description: "Client ID",
					label: { key: "test.client-id" },
				},
				clientSecret: {
					secret: true as const,
					type: "string" as const,
					description: "Client secret",
					label: { key: "test.client-secret" },
				},
			},
		},
		oauthProviders: [
			{
				slug: "account",
				scopes: ["read", "offline"],
				pkce: options.pkce ?? "S256",
				name: { key: "test.account" },
				...(options.accessTokenLifetimeSeconds === undefined
					? {}
					: { accessTokenLifetimeSeconds: options.accessTokenLifetimeSeconds }),
				clientIdConfigKey: "clientId",
				clientSecretConfigKey: "clientSecret",
				tokenUrl: "https://accounts.example.test/token",
				tokenEndpointAuth: "client_secret_basic" as const,
				authorizeUrl: "https://accounts.example.test/authorize?prompt=consent",
			},
		],
		integrationProviders: [
			{
				lot: "yank" as const,
				scriptSlug: `${slug}.task`,
				slug: integrationProviderSlug,
				name: { key: "test.oauth-yank" },
				...(options.entitlement === undefined ? {} : { entitlement: options.entitlement }),
				description: { key: "test.yank-with-a-linked-account" },
				settingsSchema: {
					fields: {
						account: oauthConnectionField("test.account"),
						backup: oauthConnectionField("test.backup-account"),
						endpoint: {
							type: "string" as const,
							description: "Endpoint",
							label: { key: "test.endpoint" },
						},
					},
				},
			},
		],
	};
	return {
		...plugin,
		manifest,
		catalogs: manifestCatalogs(manifest),
		contentHash: pluginContentHash(
			fixturePluginSource.hash,
			manifest,
			manifestCatalogs(manifest),
			plugin.scripts,
			plugin.compiledClient,
		),
	};
};
