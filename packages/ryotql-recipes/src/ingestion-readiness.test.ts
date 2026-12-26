import { expect, it } from "bun:test";

import type { DefinitionOwner } from "@ryot-io/contract/modules/plugins/references";
import { PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import { assert } from "@ryot-io/testing/assert";
import { Result } from "effect";

import { evaluateImportSourceReadiness, importSourcesRecipe } from "./import-sources";
import {
	evaluateIntegrationProviderReadiness,
	integrationProvidersRecipe,
} from "./integration-providers";
import { bindRecipe, rowsResult } from "./test-utils";

const owner = { kind: "plugin", pluginId: PluginId.make("plugin-owner") } satisfies DefinitionOwner;
const packageId = PluginPackageId.make("ryot/fixture");

const script = (slug: string, keys: ReadonlyArray<string> = []) => ({
	slug,
	capabilities: [],
	oauthConnectionFields: [],
	executableDependencies: [],
	optionalPluginConfigKeys: [],
	requiredPluginConfigKeys: keys,
});

it("uses the same catalog snapshot for unconditional and settings-selected import readiness", () => {
	const sourceRow = {
		packageId,
		id: "source",
		slug: "source",
		exportHelp: null,
		isStartable: true,
		pluginScope: "user",
		workflowSlug: "import",
		pluginId: owner.pluginId,
		missingPluginConfigKeys: [],
		requiredPluginConfigKeys: [],
		installationId: "installation",
		name: { key: "test.source", namespace: "plugin-1" },
		description: { key: "test.source", namespace: "plugin-1" },
		plan: { selections: { collector: { field: "mode", cases: { api: "api", export: "export" } } } },
		inputSchema: {
			unknownKeys: "strict",
			fields: {
				mode: {
					type: "enum",
					label: "Mode",
					description: "Mode",
					defaultValue: "export",
					choices: { kind: "static", values: [{ value: "api" }, { value: "export" }] },
				},
			},
		},
		readinessMetadata: {
			configLabels: {},
			oauthProviders: [],
			availableConfigKeys: [],
			workflows: [{ slug: "import", scriptSlug: "root" }],
			scripts: [
				{
					...script("root"),
					executableDependencies: [
						{
							slug: "api",
							kind: "operation",
							selection: { key: "api", id: "collector", stage: "settings" },
						},
						{
							slug: "export",
							kind: "operation",
							selection: { key: "export", id: "collector", stage: "settings" },
						},
					],
				},
				script("api", ["token"]),
				script("export"),
			],
		},
	};
	const foreignPluginId = PluginId.make("foreign-owner");
	const snapshot = Result.getOrThrow(
		bindRecipe(importSourcesRecipe, { limit: 2 }).decode({
			data: {
				sources: rowsResult(
					[
						sourceRow,
						{
							...sourceRow,
							id: "foreign-source",
							packageId: "test/other",
							pluginId: foreignPluginId,
						},
					],
					{ limit: 2, hasMore: false, nextCursor: null },
				),
			},
		}),
	);
	const [source, foreignSource] = snapshot.items;
	assert(source);
	expect(source.id).toBe("source");
	expect(source.readiness).toEqual({ plan: null, ready: true, blockReasons: [] });
	assert(foreignSource);
	expect(foreignSource.id).toBe("foreign-source");
	expect(foreignSource.readiness).toEqual({ plan: null, ready: true, blockReasons: [] });
	expect(foreignSource.reference).toEqual({
		slug: "source",
		owner: { kind: "plugin", pluginId: foreignPluginId },
	});
	expect(evaluateImportSourceReadiness(source, { mode: undefined })).toEqual({
		ready: true,
		blockReasons: [],
		plan: { operation: "import", selection: { collector: "export" } },
	});
	const { mode } = source.inputSchema.fields;
	assert(mode?.type === "enum");
	expect(
		evaluateImportSourceReadiness(
			{ ...source, inputSchema: { fields: { mode: { ...mode, defaultValue: undefined } } } },
			{},
		),
	).toEqual({ plan: null, ready: true, blockReasons: [] });
	expect(evaluateImportSourceReadiness(source, { mode: "api" }).blockReasons).toEqual([
		{ key: "token", code: "configuration-required" },
	]);
	expect(
		evaluateImportSourceReadiness({ ...source, isStartable: false }, { mode: "export" }).ready,
	).toBe(false);
});

it("matches selected OAuth connections to their settings field, provider and integration binding", () => {
	const data = {
		providers: rowsResult(
			[
				{
					packageId,
					plan: null,
					lot: "yank",
					browser: null,
					id: "provider",
					hasScript: true,
					slug: "provider",
					entitlement: null,
					scriptSlug: "root",
					pluginScope: "user",
					pluginId: owner.pluginId,
					installationId: "installation",
					name: { key: "test.provider", namespace: "plugin-1" },
					description: { key: "test.provider", namespace: "plugin-1" },
					settingsSchema: {
						fields: {
							account: {
								type: "string",
								label: "Account",
								description: "Account",
								validation: { required: true },
								format: { provider: "remote", kind: "oauth-connection" },
							},
						},
					},
					readinessConnections: [
						{ id: "unbound", field: "account", provider: "remote", integrationId: null },
						{ id: "bound", field: "account", provider: "remote", integrationId: "integration" },
						{ field: "account", provider: "other", integrationId: null, id: "wrong-provider" },
					],
					readinessMetadata: {
						workflows: [],
						configLabels: {},
						availableConfigKeys: ["id", "secret"],
						scripts: [{ ...script("root"), oauthConnectionFields: ["account"] }],
						oauthProviders: [
							{ slug: "remote", clientIdConfigKey: "id", clientSecretConfigKey: "secret" },
						],
					},
				},
			],
			{ limit: 1, hasMore: false, nextCursor: null },
		),
	};
	expect(
		Result.getOrThrow(bindRecipe(integrationProvidersRecipe, { limit: 1 }).decode({ data }))
			.items[0]?.readiness.ready,
	).toBe(true);
	const provider = Result.getOrThrow(
		bindRecipe(integrationProvidersRecipe, { limit: 1 }).decode({ data }),
	).items[0];
	assert(provider);
	expect(evaluateIntegrationProviderReadiness(provider, { account: "unbound" }).ready).toBe(true);
	expect(evaluateIntegrationProviderReadiness(provider, { account: "bound" }).blockReasons).toEqual(
		[{ key: "account", code: "connection-required" }],
	);
	expect(
		evaluateIntegrationProviderReadiness(provider, { account: "bound" }, "integration").ready,
	).toBe(true);
	expect(evaluateIntegrationProviderReadiness(provider, { account: "bound" }, "other").ready).toBe(
		false,
	);
	expect(evaluateIntegrationProviderReadiness(provider, { account: "wrong-provider" }).ready).toBe(
		false,
	);
	expect(evaluateIntegrationProviderReadiness(provider, { other: "unbound" }).ready).toBe(false);
	expect(
		evaluateIntegrationProviderReadiness({ ...provider, hasScript: false }, { account: "unbound" })
			.ready,
	).toBe(false);
});

it("uses the provider plan to select settings-dependent executable requirements", () => {
	const data = {
		providers: rowsResult(
			[
				{
					packageId,
					lot: "sink",
					browser: null,
					hasScript: true,
					id: "conditional",
					entitlement: null,
					scriptSlug: "root",
					slug: "conditional",
					pluginScope: "user",
					pluginId: owner.pluginId,
					readinessConnections: [],
					installationId: "installation",
					name: { namespace: "plugin-1", key: "test.conditional" },
					description: { namespace: "plugin-1", key: "test.conditional-provider" },
					plan: {
						selections: {
							collector: { field: "remote", cases: { true: "remote", false: "local" } },
						},
					},
					settingsSchema: {
						fields: {
							remote: {
								type: "boolean",
								label: "Remote",
								defaultValue: false,
								description: "Use remote service",
							},
						},
					},
					readinessMetadata: {
						workflows: [],
						configLabels: {},
						oauthProviders: [],
						availableConfigKeys: [],
						scripts: [
							{
								...script("root"),
								executableDependencies: [
									{
										slug: "remote",
										kind: "operation",
										selection: { key: "remote", id: "collector", stage: "settings" },
									},
									{
										slug: "local",
										kind: "operation",
										selection: { key: "local", id: "collector", stage: "settings" },
									},
								],
							},
							script("remote", ["token"]),
							script("local"),
						],
					},
				},
			],
			{ limit: 1, hasMore: false, nextCursor: null },
		),
	};
	const provider = Result.getOrThrow(
		bindRecipe(integrationProvidersRecipe, { limit: 1 }).decode({ data }),
	).items[0];
	assert(provider);
	expect(evaluateIntegrationProviderReadiness(provider, {})).toEqual({
		ready: true,
		blockReasons: [],
		plan: { operation: "root", selection: { collector: "local" } },
	});
	expect(evaluateIntegrationProviderReadiness(provider, { remote: true })).toEqual({
		ready: false,
		plan: { operation: "root", selection: { collector: "remote" } },
		blockReasons: [{ key: "token", code: "configuration-required" }],
	});
});
