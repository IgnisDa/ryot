import { expect, it } from "bun:test";

import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { emptySandboxExecutionMetadata, fixtureManifest } from "@ryot-io/contract/testing";
import type { PluginClientImport } from "@ryot-io/plugin-client-contract";
import { assert } from "@ryot-io/testing/assert";

import { authorityGrowth } from "./growth";
import { pluginAuthority } from "./projection";

const authority = (manifest: PluginManifest, imports: ReadonlyArray<PluginClientImport> = []) =>
	pluginAuthority(
		manifest,
		manifest.scripts.map((metadata) => ({ metadata })),
		imports,
	);

const growth = (base: PluginManifest, candidate: PluginManifest) =>
	authorityGrowth(authority(base), authority(candidate));

const manifest = (overrides: Partial<PluginManifest> = {}): PluginManifest => ({
	...fixtureManifest(),
	...overrides,
});

const operation = (
	slug: string,
	overrides: { readonly readOnly?: boolean; readonly auth?: "user" | "integration" } = {},
): PluginManifest["operations"][number] => {
	const fields = {
		slug,
		input: {},
		output: {},
		title: `Operation ${slug}`,
		description: `Runs ${slug}`,
		scriptSlug: `script.${slug}`,
		hints: overrides.readOnly
			? { readOnly: true, idempotent: true, destructive: false }
			: { readOnly: false, idempotent: false, destructive: false },
	};
	return overrides.auth === "integration"
		? { ...fields, auth: "integration" }
		: { ...fields, auth: "user", demoAccess: "allowed" };
};

const serverUrlField = {
	type: "string",
	description: "Server",
	label: { key: "test.server" },
	format: { kind: "server-url" },
} as const;

const oauthProvider = (scopes: ReadonlyArray<string>) => ({
	scopes,
	pkce: "S256" as const,
	slug: "fixture-oauth",
	name: { key: "test.oauth" },
	clientIdConfigKey: "clientId",
	clientSecretConfigKey: "clientSecret",
	tokenUrl: "https://auth.example.com/token",
	tokenEndpointAuth: "client_secret_post" as const,
	authorizeUrl: "https://accounts.example.com/authorize",
});

const integration = (lot: "yank" | "sink") => ({
	lot,
	slug: "fixture-sync",
	scriptSlug: "script.sync",
	name: { key: "test.sync" },
	description: { key: "test.sync-description" },
	settingsSchema: { fields: {}, unknownKeys: "strict" as const },
});

const membership = (
	join: Partial<NonNullable<PluginManifest["memberships"]>[number]["join"]> = {},
) => ({
	slug: "fixture-membership",
	relationshipSchemaSlug: "fixture-link",
	targetEntitySchemaSlug: "fixture-entity",
	memberEntitySchemaSlugs: ["fixture-entity"],
	join: {
		events: false,
		entityCreate: [],
		providerImport: false,
		kernelCollectionAdd: false,
		...join,
	},
});

const dependency = { scope: "system" as const, packageId: PluginPackageId.make("test/library") };

const entityName = { key: "test.fixture" };

it("lists everything a first installation may do", () => {
	expect(
		authorityGrowth(
			null,
			authority(
				manifest({
					httpOrigins: ["https://api.example.com"],
					operations: [operation("read", { readOnly: true }), operation("write")],
					crons: [
						{
							slug: "daily",
							scriptSlug: "script.daily",
							schedule: { cron: "0 9 * * *" },
							description: "Every day at 09:00",
						},
					],
				}),
			),
		),
	).toEqual([
		{ kind: "site", origin: "https://api.example.com" },
		{ kind: "schedule", description: "Every day at 09:00" },
		{
			stage: "after",
			kind: "reaction",
			target: { resource: "entity", entity: entityName, operation: "create" },
		},
		{
			stage: "after",
			kind: "reaction",
			target: { resource: "signal", signal: { key: "test.fixture-signal" } },
		},
		{ auth: "user", reason: "added", kind: "operation", title: "Operation write" },
		{ name: entityName, kind: "entity-type" },
		{ kind: "event-type", entity: entityName, name: { key: "test.changed" } },
		{ kind: "relationship-type", name: { key: "test.fixture-link" } },
		{ kind: "signal-type", name: { key: "test.fixture-signal" } },
	]);
});

it("finds no growth in changes to screens, queries, read-only operations or properties", () => {
	const base = manifest({
		httpOrigins: ["https://api.example.com", "https://cdn.example.com"],
		crons: [
			{
				slug: "daily",
				description: "Every day",
				scriptSlug: "script.daily",
				schedule: { cron: "0 9 * * *" },
			},
		],
	});
	const [entity] = base.entitySchemas;
	const [hook] = base.hooks;
	assert(entity !== undefined && hook !== undefined);
	expect(
		growth(base, {
			...base,
			httpOrigins: ["https://api.example.com"],
			client: { homeView: null, routes: { "/": "home" } },
			operations: [operation("lookup", { readOnly: true })],
			hooks: [{ ...hook, name: "Renamed", slug: "renamed.automation" }],
			configSchema: {
				unknownKeys: "strict",
				fields: { label: { type: "string", description: "Label", label: { key: "test.label" } } },
			},
			crons: [
				{
					slug: "renamed",
					scriptSlug: "script.renamed",
					description: "Every morning",
					schedule: { cron: "0 9 * * *" },
				},
			],
			entitySchemas: [
				{
					...entity,
					propertiesSchema: {
						fields: {
							...entity.propertiesSchema.fields,
							extra: { type: "string", description: "Extra", label: { key: "test.extra" } },
						},
					},
				},
			],
		}),
	).toEqual([]);
});

const origins = (base: ReadonlyArray<string>, candidate: ReadonlyArray<string>) =>
	growth(manifest({ httpOrigins: base }), manifest({ httpOrigins: candidate }));

it("covers concrete origins with a wildcard but no wildcard with a narrower one", () => {
	expect(
		origins(["https://*.example.com"], ["https://api.example.com", "https://*.example.com"]),
	).toEqual([]);
	expect(origins(["https://api.example.com"], ["https://*.example.com"])).toEqual([
		{ kind: "site", origin: "https://*.example.com" },
	]);
	expect(
		origins(["https://*.example.com"], ["https://a.b.example.com", "https://*.api.example.com"]),
	).toEqual([
		{ kind: "site", origin: "https://*.api.example.com" },
		{ kind: "site", origin: "https://a.b.example.com" },
	]);
});

it("counts entered servers and new OAuth providers, origins or scopes", () => {
	expect(
		growth(
			manifest(),
			manifest({ configSchema: { unknownKeys: "strict", fields: { server: serverUrlField } } }),
		),
	).toEqual([{ kind: "entered-server", source: { kind: "config" } }]);
	expect(growth(manifest(), manifest({ oauthProviders: [oauthProvider(["read"])] }))).toEqual([
		{
			scopes: ["read"],
			kind: "oauth-provider",
			name: { key: "test.oauth" },
			sites: ["https://accounts.example.com", "https://auth.example.com"],
		},
	]);
	expect(
		growth(
			manifest({ oauthProviders: [oauthProvider(["read"])] }),
			manifest({
				oauthProviders: [
					{ ...oauthProvider(["write", "read"]), tokenUrl: "https://tokens.example.com/token" },
				],
			}),
		),
	).toEqual([
		{
			scopes: ["write"],
			kind: "oauth-access",
			name: { key: "test.oauth" },
			sites: ["https://tokens.example.com"],
		},
	]);
});

it("counts write operations, a switch to writing and an access change, not read-only additions", () => {
	expect(
		growth(
			manifest({
				operations: [
					operation("lookup", { readOnly: true }),
					operation("sync", { readOnly: true }),
					operation("save"),
				],
			}),
			manifest({
				operations: [
					operation("lookup", { readOnly: true }),
					operation("search", { readOnly: true }),
					operation("sync"),
					operation("save", { auth: "integration" }),
					operation("delete"),
				],
			}),
		),
	).toEqual([
		{ auth: "user", reason: "added", kind: "operation", title: "Operation delete" },
		{ reason: "access", kind: "operation", auth: "integration", title: "Operation save" },
		{ auth: "user", reason: "writes", kind: "operation", title: "Operation sync" },
	]);
});

it("counts new schedule values, reaction targets and fold inputs", () => {
	const base = manifest();
	const [entity] = base.entitySchemas;
	const [hook] = base.hooks;
	assert(entity !== undefined && hook !== undefined);
	expect(
		growth(base, {
			...base,
			crons: [
				{
					slug: "rare",
					description: "Rarely",
					scriptSlug: "script.rare",
					schedule: { tier: "infrequent" },
				},
			],
			entitySchemas: [
				{
					...entity,
					fold: { entityProperties: [], scriptSlug: "script.fold", eventSchemaSlugs: ["changed"] },
				},
			],
			hooks: [
				{
					...hook,
					targets: [
						...hook.targets,
						{ resource: "entity", operation: "update", entitySchemaSlug: "fixture-entity" },
					],
				},
			],
		}),
	).toEqual([
		{ kind: "infrequent-schedule" },
		{
			stage: "after",
			kind: "reaction",
			target: { resource: "entity", entity: entityName, operation: "update" },
		},
		{ kind: "fold-input", subject: entityName, event: { key: "test.changed" } },
	]);
});

it("counts new membership joins, data types, ingestion and capabilities", () => {
	const base = manifest({
		memberships: [membership()],
		integrationProviders: [integration("yank")],
	});
	expect(
		growth(base, {
			...base,
			integrationProviders: [integration("sink")],
			memberships: [membership({ events: true, entityCreate: ["fixture-entity"] })],
			userBootstrap: [{ slug: "welcome", description: "Welcome", scriptSlug: "script.welcome" }],
			scripts: [
				...base.scripts,
				{
					...emptySandboxExecutionMetadata,
					name: "Fetch",
					kind: "operation",
					slug: "script.fetch",
					capabilities: ["httpCall"],
					entry: "backend/fetch.sandbox.ts",
				},
			],
			signalSchemas: [
				...base.signalSchemas,
				{
					slug: "fixture.other",
					catalogState: "active",
					propertiesSchema: { fields: {} },
					audiencePolicy: { kind: "actor" },
					name: { key: "test.other-signal" },
					notificationHookSlug: "fixture.automation",
				},
			],
		}),
	).toEqual([
		{ target: entityName, entity: entityName, kind: "membership-create" },
		{ join: "events", target: entityName, kind: "membership-join" },
		{ kind: "signal-type", name: { key: "test.other-signal" } },
		{ kind: "bootstrap", description: "Welcome" },
		{ lot: "sink", kind: "integration", name: { key: "test.sync" } },
		{ kind: "capability", capability: "httpCall" },
	]);
});

it("counts a membership retargeted to another entity type as growth", () => {
	const base = manifest({
		memberships: [membership({ events: true, entityCreate: ["fixture-entity"] })],
	});
	const [entity] = base.entitySchemas;
	assert(entity);
	expect(
		growth(base, {
			...base,
			entitySchemas: [entity, { ...entity, slug: "fixture-other", name: { key: "test.other" } }],
			memberships: [
				{
					...membership({ events: true, entityCreate: ["fixture-entity"] }),
					targetEntitySchemaSlug: "fixture-other",
				},
			],
		}).filter(({ kind }) => kind.startsWith("membership")),
	).toEqual([
		{ entity: entityName, kind: "membership-create", target: { key: "test.other" } },
		{ join: "events", kind: "membership-join", target: { key: "test.other" } },
	]);
});

it("counts new dependencies and newly imported exports", () => {
	const base = manifest({ dependencies: { library: dependency } });
	const candidate = manifest({
		dependencies: {
			library: dependency,
			extra: { scope: "user", packageId: PluginPackageId.make("test/extra") },
		},
	});
	expect(
		authorityGrowth(
			authority(base, [{ exportName: "card", reference: dependency }]),
			authority(candidate, [
				{ exportName: "card", reference: dependency },
				{ exportName: "page", reference: dependency },
				{ exportName: "list", reference: dependency },
			]),
		),
	).toEqual([
		{
			kind: "plugin-dependency",
			reference: { scope: "user", packageId: PluginPackageId.make("test/extra") },
		},
		{ kind: "plugin-export", reference: dependency },
	]);
});
