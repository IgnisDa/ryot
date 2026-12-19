import { describe, expect } from "bun:test";

import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Result, Schema } from "effect";

import { EntitySchemaSlug, PluginPackageId } from "../../schema/brands";
import { emptySandboxExecutionMetadata } from "../../testing";
import { uploadContentTypeExtensions } from "../assets/upload-policy";
import {
	AuthoredPluginManifest,
	collectionPagePath,
	definePlugin,
	manifestTexts,
	PLUGIN_DEPENDENCY_LIMITS,
	PluginFold,
	PluginManifest,
	pluginNetworkAccess,
	PluginOperation,
} from "./manifest";

const packageId = PluginPackageId.make("test/contract");

const queryDocument = {
	queries: {
		entities: {
			from: { alias: "entity", table: "entity" },
			output: {
				orderBy: [],
				type: "rows",
				pagination: { limit: 20 },
				fields: [
					{ key: "entityId", expr: { field: "id", type: "column", tableAlias: "entity" } },
					{ key: "title", expr: { field: "name", type: "column", tableAlias: "entity" } },
				],
			},
		},
	},
} as const;

const authoredManifest = definePlugin({
	httpRateLimits: [],
	relationshipSchemas: [],
	userBootstrap: [
		{
			slug: "bootstrap.test",
			description: "Bootstrap user data",
			scriptSlug: "provider.test.preload",
		},
	],
	metadata: {
		packageId,
		icon: "box",
		version: "1.0.0",
		name: { key: "test.test" },
		description: { key: "test.test-plugin" },
	},
	crons: [
		{
			slug: "refresh.test",
			scriptSlug: "automation.test",
			schedule: { cron: "0 * * * *" },
			description: "Refresh test data",
		},
	],
	entitySchemas: [
		{
			icon: "box",
			eventSchemas: [],
			slug: "entity.test",
			name: { key: "test.entity" },
			propertiesSchema: { fields: {} },
		},
	],
	signalSchemas: [
		{
			slug: "test.signal",
			catalogState: "active",
			propertiesSchema: { fields: {} },
			name: { key: "test.test-signal" },
			audiencePolicy: { kind: "actor" },
			notificationHookSlug: "test.notify",
		},
	],
	configSchema: {
		unknownKeys: "strict",
		fields: {
			TEST_KEY: {
				secret: true,
				type: "string",
				description: "Test plugin key",
				label: { key: "test.test-key" },
				validation: { minLength: 1, required: true },
			},
		},
	},
	savedViews: [
		{
			sortOrder: 0,
			icon: "bookmark",
			slug: "all-entities",
			dataSources: queryDocument,
			name: { key: "test.all-entities" },
			renderer: { kind: "kernel", name: "results-table" },
			settings: {
				pageSize: 20,
				sourceName: "entities",
				rowKeyFields: ["entityId"],
				entityLink: { entityIdField: "entityId" },
				columns: [{ field: "title", displayKind: "text", label: { key: "test.title" } }],
			},
		},
	],
});

const derived = {
	folds: [],
	ryotRelease: "11.0.0",
	workflows: [{ slug: "refresh.workflow", scriptSlug: "workflow.test" }],
	providers: [
		{
			slug: "provider.test",
			name: { key: "test.test-provider" },
			rootEntitySchemaSlug: "entity.test",
			information: { source: "Test source", canonicalLanguage: "en" },
		},
	],
	hooks: [
		{
			stage: "after",
			slug: "test.notify",
			name: "Test notification",
			scriptSlug: "automation.test",
			targets: [
				{
					operation: "emit",
					resource: "signal",
					owner: { kind: "self" },
					signalSchemaSlug: "test.signal",
				},
			],
		},
	],
	integrationProviders: [
		{
			lot: "yank",
			slug: "integration.yank",
			scriptSlug: "automation.test",
			name: { key: "test.test-yank" },
			description: { key: "test.yank-test-data" },
			settingsSchema: {
				fields: {
					apiKey: {
						secret: true,
						type: "string",
						label: { key: "test.api-key" },
						description: "Provider API key",
					},
				},
			},
		},
		{
			lot: "push",
			slug: "integration.push",
			settingsSchema: { fields: {} },
			name: { key: "test.test-push" },
			description: { key: "test.push-test-data" },
		},
	],
	importSources: [
		{
			slug: "import.test",
			workflowSlug: "refresh.workflow",
			name: { key: "test.test-import-source" },
			description: { key: "test.import-test-data-from-a-file" },
			exportHelp: {
				docsUrl: "https://example.com/export",
				steps: [{ key: "test.export-the-data-as-json" }, { key: "test.upload-the-exported-file" }],
			},
			inputSchema: {
				unknownKeys: "strict",
				fields: {
					file: {
						type: "string",
						label: { key: "test.file" },
						validation: { required: true },
						description: "Exported JSON file",
						format: { kind: "upload", allowedFileExtensions: ["json"] },
					},
				},
			},
		},
	],
} as const;

const scripts = [
	{
		kind: "automation",
		runtimeImports: [],
		capabilities: ["log"],
		name: "Test automation",
		slug: "automation.test",
		oauthConnectionFields: [],
		executableDependencies: [],
		automationType: "automation",
		requiredPluginConfigKeys: [],
		optionalPluginConfigKeys: [],
		entry: "scripts/test.sandbox.ts",
		inputProjection: {
			signal: { properties: [] },
			providerEntityImport: true,
			event: { properties: [], compareProperties: [] },
			entity: { properties: [], compareProperties: [], parentEntityProperties: [] },
			relationship: { properties: [], compareProperties: [], parentEntityProperties: [] },
		},
	},
	{
		...emptySandboxExecutionMetadata,
		kind: "operation",
		name: "Test operation",
		slug: "operation.test",
		entry: "scripts/operation.sandbox.ts",
	},
	{
		kind: "provider",
		...emptySandboxExecutionMetadata,
		name: "provider.test",
		slug: "provider.test",
		entry: "scripts/provider.sandbox.ts",
		providerOperations: ["details", "search"],
		searchOptionsSchema: {
			unknownKeys: "strict",
			fields: {
				passRawQuery: {
					type: "boolean",
					label: { key: "test.pass-raw-query" },
					description: "Pass the query without modification",
				},
			},
		},
	},
	{
		kind: "operation",
		...emptySandboxExecutionMetadata,
		name: "Test provider preload",
		slug: "provider.test.preload",
		entry: "scripts/provider-preload.sandbox.ts",
	},
	{
		kind: "workflow",
		...emptySandboxExecutionMetadata,
		name: "Test workflow",
		slug: "workflow.test",
		entry: "scripts/workflow.sandbox.ts",
	},
] as const;

const operations = [
	{
		auth: "user",
		slug: "resolve.test",
		demoAccess: "allowed",
		input: { type: "object" },
		output: { type: "object" },
		title: "Fixture operation",
		scriptSlug: "operation.test",
		description: "Resolve test references",
		hints: { idempotent: true, destructive: false },
	},
] as const;

const manifest = { ...authoredManifest, ...derived, scripts, operations };

const providerScript = scripts[2];

const decodeWith = (fields: Record<string, unknown>) =>
	Schema.decodeEffect(PluginManifest)({ ...manifest, ...fields });

const withProviderScript = (fields: Record<string, unknown>) => ({
	...manifest,
	scripts: manifest.scripts.map((script) =>
		script.slug === providerScript.slug ? { ...script, ...fields } : script,
	),
});

type DeclaredEditorRelationship = {
	readonly slug: string;
	readonly direction: "parent" | "outgoing" | "incoming";
};
const outgoing = (slug: string): DeclaredEditorRelationship => ({ slug, direction: "outgoing" });
const incoming = (slug: string): DeclaredEditorRelationship => ({ slug, direction: "incoming" });

const editorRelationship = (slug: string, sourceEntitySchemaSlug: null | string) => ({
	slug,
	sourceEntitySchemaSlug,
	propertiesSchema: { fields: {} },
	name: { key: "test.relationship" },
	targetEntitySchemaSlug: "target.test",
});

const childEntitySchema = {
	icon: "box",
	eventSchemas: [],
	slug: "entity.child",
	name: { key: "test.child" },
	propertiesSchema: {
		fields: {
			parentExternalId: { type: "string", description: "Parent ID", label: { key: "test.parent" } },
		},
	},
};

const translationCandidate = (fields: Record<string, unknown>) => ({
	...withProviderScript(fields),
	entitySchemas: [...manifest.entitySchemas, childEntitySchema],
});

const relatedCandidate = (fields: Record<string, unknown>) => ({
	...translationCandidate(fields),
	relationshipSchemas: [
		...manifest.relationshipSchemas,
		{
			slug: "child.parts",
			name: { key: "test.parts" },
			propertiesSchema: { fields: {} },
			sourceEntitySchemaSlug: "entity.test",
			targetEntitySchemaSlug: "entity.child",
		},
	],
});

const withRestriction = (restriction: Record<string, unknown>) => ({
	...manifest,
	entitySchemas: [
		{
			...manifest.entitySchemas[0],
			restriction: { label: { key: "test.restricted" }, ...restriction },
			propertiesSchema: {
				fields: {
					year: { type: "integer", description: "Year", label: { key: "test.year" } },
					title: { type: "string", description: "Title", label: { key: "test.title" } },
					adult: { type: "boolean", description: "Adult", label: { key: "test.adult" } },
				},
			},
		},
	],
});

describe("definePlugin", () => {
	it.effect(
		"accepts explicit root and child translation selections from the same plugin",
		() =>
			Effect.gen(function* () {
				const translated = {
					providerOperations: ["details", "search", "translate"],
					translationInputs: { "entity.test": [], "entity.child": ["parentExternalId"] },
				};
				expect(
					(yield* Schema.decodeUnknownEffect(PluginManifest)(translationCandidate(translated)))
						.scripts[2],
				).toMatchObject({ translationInputs: translated.translationInputs });
				for (const translationInputs of [
					{ "foreign.entity": [] },
					{ "entity.child": ["undeclared"] },
					{ "entity.child": ["parentExternalId", "parentExternalId"] },
					{},
				]) {
					expect(
						Schema.decodeUnknownResult(PluginManifest)(
							translationCandidate({ ...translated, translationInputs }),
						),
					).toSatisfy(Result.isFailure);
				}
				for (const providerOperations of [
					["details", "search"],
					["details", "search", "resolve"],
				]) {
					expect(
						Schema.decodeUnknownResult(PluginManifest)(
							translationCandidate({ ...translated, providerOperations }),
						),
					).toSatisfy(Result.isFailure);
				}
				expect(
					Schema.decodeUnknownResult(PluginManifest)(
						translationCandidate({ providerOperations: translated.providerOperations }),
					),
				).toSatisfy(Result.isFailure);
			}),
		testTimeout,
	);

	it.effect(
		"accepts related inputs only for child schemas, declared properties and anchored relationships",
		() =>
			Effect.gen(function* () {
				const group = {
					direction: "incoming",
					synchronization: "authoritative",
					relationshipSchemaSlug: "child.parts",
				};
				const related = {
					providerOperations: ["details", "search", "related"],
					relatedInputs: { "entity.child": { groups: [group], properties: ["parentExternalId"] } },
				};
				expect(
					(yield* Schema.decodeUnknownEffect(PluginManifest)(relatedCandidate(related))).scripts[2],
				).toMatchObject({ relatedInputs: related.relatedInputs });
				expect(
					yield* Schema.decodeUnknownEffect(PluginManifest)(
						relatedCandidate({ providerOperations: related.providerOperations }),
					),
				).toBeTruthy();
				for (const relatedInputs of [
					{ "entity.test": { properties: [], groups: [group] } },
					{ "entity.child": { groups: [group], properties: ["undeclared"] } },
					{ "entity.child": { properties: [], groups: [{ ...group, direction: "outgoing" }] } },
					{ "entity.child": { properties: [], groups: [group, group] } },
					{ "entity.child": { groups: [], properties: [] } },
					{},
				]) {
					expect(
						Schema.decodeUnknownResult(PluginManifest)(
							relatedCandidate({ ...related, relatedInputs }),
						),
					).toSatisfy(Result.isFailure);
				}
				expect(
					Schema.decodeUnknownResult(PluginManifest)(
						relatedCandidate({ ...related, providerOperations: ["details", "search"] }),
					),
				).toSatisfy(Result.isFailure);
			}),
		testTimeout,
	);

	it.effect(
		"accepts after hooks on plugin-owned collection reviews and membership",
		() =>
			Effect.gen(function* () {
				const decoded = yield* Schema.decodeUnknownEffect(PluginManifest)({
					...manifest,
					relationshipSchemas: [
						...manifest.relationshipSchemas,
						{
							slug: "member-of",
							name: { key: "test.member-of" },
							propertiesSchema: { fields: {} },
							sourceEntitySchemaSlug: "collection",
							targetEntitySchemaSlug: "collection",
						},
					],
					entitySchemas: [
						...manifest.entitySchemas,
						{
							icon: "box",
							slug: "collection",
							name: { key: "test.collection" },
							propertiesSchema: { fields: {} },
							eventSchemas: [
								{ slug: "review", name: { key: "test.review" }, propertiesSchema: { fields: {} } },
							],
						},
					],
					hooks: [
						...manifest.hooks,
						{
							stage: "after",
							slug: "collection.review",
							name: "Review collection",
							scriptSlug: "automation.test",
							targets: [
								{
									resource: "event",
									operation: "create",
									owner: { kind: "self" },
									eventSchemaSlug: "review",
									entitySchemaSlug: "collection",
								},
							],
						},
						...(["archive", "mirror"] as const).map((provider) => ({
							stage: "after",
							slug: `${provider}.push`,
							name: `Push to ${provider}`,
							scriptSlug: "automation.test",
							targets: [
								{
									operation: "create",
									owner: { kind: "self" },
									resource: "relationship",
									relationshipSchemaSlug: "member-of",
								},
							],
						})),
					],
				});
				expect(decoded.entitySchemas.map(({ slug }) => slug)).toEqual([
					"entity.test",
					"collection",
				]);
				expect(decoded.relationshipSchemas.map(({ slug }) => slug)).toEqual(["member-of"]);
				expect(decoded.hooks.map(({ slug }) => slug)).toEqual([
					"test.notify",
					"collection.review",
					"archive.push",
					"mirror.push",
				]);
			}),
		testTimeout,
	);

	it("preserves manifest literals", () => {
		const scriptKind: "automation" = manifest.scripts[0].kind;
		const cron = manifest.crons[0];
		const scriptSlug: "automation.test" = cron.scriptSlug;

		expect(scriptSlug).toBe("automation.test");
		expect(scriptKind).toBe("automation");
	});

	it("contains only the supported manifest sections", () => {
		type HasCrons = "crons" extends keyof PluginManifest ? true : false;
		type HasWorkflows = "workflows" extends keyof PluginManifest ? true : false;
		type HasOperations = "operations" extends keyof PluginManifest ? true : false;
		type HasCapabilities = "capabilities" extends keyof PluginManifest ? true : false;
		type HasUserBootstrap = "userBootstrap" extends keyof PluginManifest ? true : false;
		type HasImportSources = "importSources" extends keyof PluginManifest ? true : false;
		type HasIntegrationProviders = "integrationProviders" extends keyof PluginManifest
			? true
			: false;

		const optionalSections: [
			HasCapabilities,
			HasCrons,
			HasOperations,
			HasWorkflows,
			HasImportSources,
			HasUserBootstrap,
			HasIntegrationProviders,
		] = [false, true, true, true, true, true, true];

		expect(optionalSections).toEqual([false, true, true, true, true, true, true]);
	});

	it.effect(
		"decodes the manifest with the canonical Effect schema",
		() =>
			Effect.gen(function* () {
				expect(yield* Schema.decodeEffect(PluginManifest)(manifest)).toEqual(manifest);
				expect((yield* Schema.decodeEffect(PluginManifest)(manifest)).scripts[2]).toMatchObject({
					searchOptionsSchema: { unknownKeys: "strict" },
				});
			}),
		testTimeout,
	);

	it.effect(
		"accepts a declarative client manifest",
		() =>
			Effect.gen(function* () {
				const client = {
					homeView: null,
					exports: {
						page: {
							kind: "page" as const,
							settingsSchema: { fields: {} },
							entry: "client/pages/index.tsx",
							automaticEntityPresentations: false,
						},
					},
				};
				const decoded = yield* Schema.decodeEffect(PluginManifest)({ ...manifest, client });

				expect(decoded.client).toEqual(client);
			}),
		testTimeout,
	);

	it.effect(
		"decodes declarative public client exports by kind",
		() =>
			Effect.gen(function* () {
				const client = {
					homeView: null,
					notFoundPage: "dashboard",
					routes: {
						"/": "dashboard",
						"/things/$thingId": "dashboard",
						"/collections/$collectionId/related": "dashboard",
					},
					entities: {
						thing: {
							createRoute: "/",
							detailPage: "dashboard",
							gridPresentation: "row",
							presentation: { owner: [], entity: [] },
						},
					},
					collectionPages: {
						related: {
							icon: "sparkles",
							label: { key: "test.related-things" },
							entitySchemaSlugs: ["thing"] as const,
							route: "/collections/$collectionId/related",
						},
					},
					exports: {
						card: {
							entry: "client/card.tsx",
							kind: "component" as const,
							automaticEntityPresentations: false,
						},
						row: {
							entry: "client/row.tsx",
							kind: "presentation" as const,
							automaticEntityPresentations: false,
						},
						dashboard: {
							kind: "page" as const,
							entry: "client/dashboard.tsx",
							automaticEntityPresentations: true,
							settingsSchema: {
								fields: {
									title: {
										type: "string" as const,
										description: "Page title",
										label: { key: "test.title" },
									},
								},
							},
						},
					},
				};

				const manifestWithEntity = {
					...manifest,
					entitySchemas: [
						...manifest.entitySchemas,
						{
							icon: "box",
							slug: "thing",
							eventSchemas: [],
							name: { key: "test.thing" },
							propertiesSchema: { fields: {} },
						},
					],
				};
				expect(
					(yield* Schema.decodeEffect(PluginManifest)({ ...manifestWithEntity, client })).client,
				).toEqual(client);
				const withCapture = (capturePath: string) => ({
					...client,
					trackers: { "all-entities": { capturePath, search: ["thing"] } },
				});
				expect(Schema.is(PluginManifest)({ ...manifestWithEntity, client: withCapture("/") })).toBe(
					true,
				);
				const invalidClients = [
					withCapture("/missing"),
					withCapture("/things/$thingId"),
					{ ...client, trackers: { "all-entities": { search: ["thing"], providerSearch: true } } },
					{ ...client, entry: "client/index.tsx" },
					{ ...client, homeView: "missing-view" },
					{
						...client,
						exports: { dashboard: { ...client.exports.dashboard, settingsSchema: undefined } },
					},
					{
						...client,
						exports: { card: { ...client.exports.card, settingsSchema: { fields: {} } } },
					},
					{ ...client, exports: { ...client.exports, "../card": client.exports.card } },
					{ ...client, exports: { card: { ...client.exports.card, entry: "backend/card.tsx" } } },
					{ ...client, entities: { missing: { gridPresentation: "row" } } },
					{ ...client, entities: { thing: { gridPresentation: "card" } } },
					{ ...client, entities: { thing: { createRoute: "/things/new" } } },
					{ ...client, routes: { "/": "card" } },
					{ ...client, notFoundPage: "missing" },
					{
						...client,
						collectionPages: {
							related: { ...client.collectionPages.related, route: "/collections/$id/other" },
						},
					},
					{
						...client,
						collectionPages: { related: { ...client.collectionPages.related, route: "/" } },
					},
					{
						...client,
						collectionPages: {
							related: { ...client.collectionPages.related, entitySchemaSlugs: ["missing"] },
						},
					},
				];
				expect(
					invalidClients.map((invalidClient) =>
						Result.isFailure(
							Schema.decodeUnknownResult(PluginManifest)({
								...manifestWithEntity,
								client: invalidClient,
							}),
						),
					),
				).toEqual(invalidClients.map(() => true));
			}),
		testTimeout,
	);

	it.effect(
		"requires every referenced plugin package to be a declared dependency",
		() =>
			Effect.gen(function* () {
				const dependency = {
					scope: "system",
					packageId: PluginPackageId.make("test/dependency"),
				} as const;
				const queries = {
					items: {
						title: "Fixture query",
						kind: "document" as const,
						description: "Dependency entities",
						document: {
							queries: {
								items: {
									...queryDocument.queries.entities,
									where: {
										operator: "eq",
										type: "comparison",
										right: { type: "pluginId", reference: { kind: "package", ...dependency } },
										left: { type: "column", tableAlias: "entity", field: "entitySchemaPluginId" },
									},
								},
							},
						},
					},
				};
				const declared = yield* Schema.decodeEffect(PluginManifest)({
					...manifest,
					queries,
					dependencies: { library: dependency },
				});
				expect(declared.dependencies).toEqual({ library: dependency });
				const undeclared = yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({ ...manifest, queries }),
				);
				expect(String(undeclared)).toContain(
					"Referenced system package 'test/dependency' must be a declared dependency",
				);
				for (const dependencies of [
					{ fixture: { scope: "system", packageId: "fixture" } },
					{ "Fixture Alias": { scope: "system", packageId: "ryot/fixture" } },
				]) {
					yield* Effect.flip(
						Schema.decodeUnknownEffect(PluginManifest)({ ...manifest, dependencies }),
					);
				}
				const tooMany = yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						dependencies: Object.fromEntries(
							Array.from({ length: PLUGIN_DEPENDENCY_LIMITS.count + 1 }, (_, index) => [
								`library-${index}`,
								dependency,
							]),
						),
					}),
				);
				expect(String(tooMany)).toContain(
					`Expected at most ${PLUGIN_DEPENDENCY_LIMITS.count} dependencies`,
				);
			}),
		testTimeout,
	);

	it.effect(
		"accepts plugin-owned default homes and portable plugin renderers",
		() =>
			Effect.gen(function* () {
				const client = {
					homeView: "plugin-page",
					exports: {
						page: {
							kind: "page" as const,
							entry: "client/page.tsx",
							settingsSchema: { fields: {} },
							automaticEntityPresentations: false,
						},
					},
				};
				const pluginView = {
					icon: "box",
					sortOrder: 1,
					settings: {},
					dataSources: null,
					slug: "plugin-page",
					name: { key: "test.plugin-page" },
					renderer: { exportName: "page", kind: "plugin" as const },
				};

				expect(
					(yield* Schema.decodeEffect(PluginManifest)({
						...manifest,
						client,
						savedViews: [...manifest.savedViews, pluginView],
					})).savedViews[1]?.renderer,
				).toEqual({ kind: "plugin", exportName: "page" });
				for (const renderer of [
					{ kind: "custom", rendererId: "runtime-id" },
					{ kind: "plugin", exportName: "page", pluginId: "runtime-plugin-id" },
				]) {
					yield* Effect.flip(
						Schema.decodeUnknownEffect(PluginManifest)({
							...manifest,
							client,
							savedViews: [{ ...pluginView, renderer }],
						}),
					);
				}
			}),
		testTimeout,
	);

	it.effect(
		"rejects non-TypeScript export entries outside client/ or with noncanonical paths",
		() =>
			Effect.gen(function* () {
				for (const entry of [
					"index.tsx",
					"backend/index.ts",
					"client/index.js",
					"client/index.css",
					"client/../index.tsx",
					"client//index.tsx",
					"client\\index.tsx",
				]) {
					yield* Effect.flip(
						Schema.decodeEffect(PluginManifest)({
							...manifest,
							client: {
								homeView: null,
								exports: {
									page: {
										entry,
										kind: "page",
										settingsSchema: { fields: {} },
										automaticEntityPresentations: false,
									},
								},
							},
						}),
					);
				}
			}),
		testTimeout,
	);

	it("applies the same publishing restrictions before build and during installation", () => {
		const column = { key: "title", expr: { field: "name", type: "column", tableAlias: "entity" } };
		const owner = [{ ...column, key: "rating" }];
		const check = (publishing: unknown, entity: readonly unknown[] = [column]) => {
			const client = {
				homeView: null,
				entities: { "entity.test": { presentation: { owner, entity, publishing } } },
				exports: {
					card: {
						kind: "component",
						entry: "client/card.tsx",
						automaticEntityPresentations: false,
					},
				},
			};
			return [
				Result.isSuccess(
					Schema.decodeUnknownResult(AuthoredPluginManifest)({ ...authoredManifest, client }),
				),
				Result.isSuccess(Schema.decodeUnknownResult(PluginManifest)({ ...manifest, client })),
			];
		};
		expect(check({ detail: "title" })).toEqual([true, true]);
		expect(check({ detail: "rating" })).toEqual([false, false]);
		expect(check({ image: "missing" })).toEqual([false, false]);
		expect(check({ private: true, detail: "title" })).toEqual([false, false]);
		expect(
			check({ detail: "title" }, [{ ...column, expr: { ...column.expr, tableAlias: "other" } }]),
		).toEqual([false, false]);
	});
	it.effect(
		"rejects unknown client capabilities",
		() =>
			Effect.flip(
				Schema.decodeUnknownEffect(PluginManifest)({
					...manifest,
					client: {
						homeView: null,
						capabilities: ["unknown"],
						exports: {
							card: {
								kind: "component",
								entry: "client/card.tsx",
								automaticEntityPresentations: false,
							},
						},
					},
				}),
			),
		testTimeout,
	);

	it.effect(
		"keeps backend-only manifests valid",
		() =>
			Effect.gen(function* () {
				expect(yield* Schema.decodeEffect(PluginManifest)(manifest)).toEqual(manifest);
			}),
		testTimeout,
	);

	it.effect(
		"accepts import upload extensions from the supported upload policy",
		() =>
			Effect.gen(function* () {
				const [source] = manifest.importSources;
				assert(source);
				const extensions = [...new Set(Object.values(uploadContentTypeExtensions).flat())];
				const decoded = yield* Schema.decodeEffect(PluginManifest)({
					...manifest,
					importSources: [
						{
							...source,
							inputSchema: {
								...source.inputSchema,
								fields: {
									file: {
										...source.inputSchema.fields.file,
										format: { kind: "upload", allowedFileExtensions: extensions },
									},
								},
							},
						},
					],
				});

				expect(decoded.importSources[0]?.inputSchema.fields.file).toMatchObject({
					format: { kind: "upload", allowedFileExtensions: extensions },
				});
			}),
		testTimeout,
	);

	it.effect(
		"rejects unsupported import upload extensions clearly",
		() =>
			Effect.gen(function* () {
				const [source] = manifest.importSources;
				assert(source);
				expect(
					(yield* Effect.flip(
						Schema.decodeEffect(PluginManifest)({
							...manifest,
							importSources: [
								{
									...source,
									inputSchema: {
										...source.inputSchema,
										fields: {
											file: {
												...source.inputSchema.fields.file,
												format: { kind: "upload", allowedFileExtensions: ["exe"] },
											},
										},
									},
								},
							],
						}),
					)).message,
				).toContain("Unsupported import upload file extension: exe");
			}),
		testTimeout,
	);

	it.effect(
		"requires and decodes saved-view renderer settings and data sources",
		() =>
			Effect.gen(function* () {
				const [savedView] = (yield* Schema.decodeEffect(PluginManifest)(manifest)).savedViews;
				assert(savedView);

				expect(savedView.renderer).toEqual({ kind: "kernel", name: "results-table" });
				expect(savedView.dataSources).toEqual(queryDocument);
				expect(savedView.settings["sourceName"]).toBe("entities");
			}),
		testTimeout,
	);

	it.effect(
		"requires saved-view renderer settings",
		() =>
			Effect.gen(function* () {
				const [savedView] = manifest.savedViews;
				assert(savedView);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						savedViews: [{ ...savedView, settings: undefined }],
					}),
				);
			}),
		testTimeout,
	);

	it.effect(
		"rejects a plugin saved view rendered by the kernel calendar",
		() =>
			Effect.gen(function* () {
				const [savedView] = manifest.savedViews;
				assert(savedView);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						savedViews: [
							{
								...savedView,
								settings: {},
								dataSources: null,
								renderer: { kind: "kernel", name: "calendar" },
							},
						],
					}),
				);
			}),
		testTimeout,
	);

	it.effect(
		"rejects removed saved-view sandbox scripts",
		() =>
			Effect.gen(function* () {
				const [savedView] = manifest.savedViews;
				assert(savedView);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						savedViews: [{ ...savedView, sandboxScripts: {} }],
					}),
				);
			}),
		testTimeout,
	);

	it.effect(
		"normalizes strict HTTP rate limit declarations",
		() =>
			Effect.gen(function* () {
				const decoded = yield* Schema.decodeEffect(PluginManifest)({
					...manifest,
					httpOrigins: ["https://api.example.com"],
					httpRateLimits: [
						{
							requests: 90,
							intervalMs: 60_000,
							key: "catalog.example-service",
							origins: ["HTTPS://API.EXAMPLE.COM:443/"],
						},
					],
				});

				expect(decoded.httpRateLimits).toEqual([
					{
						requests: 90,
						intervalMs: 60_000,
						key: "catalog.example-service",
						origins: ["https://api.example.com"],
					},
				]);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						httpRateLimits: [
							{
								requests: 90,
								unsupported: true,
								intervalMs: 60_000,
								key: "catalog.example-service",
								origins: ["https://api.example.com"],
							},
						],
					}),
				);
			}),
		testTimeout,
	);

	it.effect(
		"rejects invalid HTTP rate limit declaration forms",
		() =>
			Effect.gen(function* () {
				const declaration = {
					requests: 1,
					intervalMs: 1_000,
					key: "catalog.test",
					origins: ["https://example.com"],
				};
				for (const candidate of [
					{ ...declaration, key: "Catalog Test" },
					{ ...declaration, origins: [] },
					{ ...declaration, requests: 0 },
					{ ...declaration, requests: 1.5 },
					{ ...declaration, intervalMs: Number.MAX_SAFE_INTEGER + 1 },
					{ ...declaration, origins: ["ftp://example.com"] },
					{ ...declaration, origins: ["https://example.com/path"] },
					{ ...declaration, origins: ["https://example.com?"] },
					{ ...declaration, origins: ["https://example.com?query=true"] },
					{ ...declaration, origins: ["https://example.com#"] },
					{ ...declaration, origins: ["https://example.com#fragment"] },
					{ ...declaration, origins: ["https://user:pass@example.com"] },
					{ ...declaration, origins: ["https://*.example.com"] },
				]) {
					yield* Effect.flip(
						Schema.decodeEffect(PluginManifest)({
							...manifest,
							httpRateLimits: [candidate],
							httpOrigins: ["https://example.com"],
						}),
					);
				}
				const { httpRateLimits: _httpRateLimits, ...missing } = manifest;
				yield* Effect.flip(Schema.decodeUnknownEffect(PluginManifest)(missing));
			}),
		testTimeout,
	);

	it.effect(
		"rejects duplicate normalized HTTP rate limit keys and origins",
		() =>
			Effect.gen(function* () {
				const declaration = {
					requests: 1,
					intervalMs: 1_000,
					key: "catalog.test",
					origins: ["https://example.com"],
				};
				for (const httpRateLimits of [
					[declaration, { ...declaration, origins: ["https://other.example.com"] }],
					[
						declaration,
						{ ...declaration, key: "catalog.other", origins: ["HTTPS://EXAMPLE.COM:443/"] },
					],
					[{ ...declaration, origins: ["https://example.com", "HTTPS://EXAMPLE.COM:443/"] }],
				]) {
					yield* Effect.flip(Schema.decodeEffect(PluginManifest)({ ...manifest, httpRateLimits }));
				}
			}),
		testTimeout,
	);

	it.effect(
		"normalizes declared HTTP origins and requires rate limits and OAuth token URLs to use them",
		() =>
			Effect.gen(function* () {
				expect((yield* decodeWith({})).httpOrigins).toBeUndefined();
				expect(
					(yield* decodeWith({
						httpOrigins: [
							"HTTPS://API.EXAMPLE.COM:443/",
							"http://example.com.:8080",
							"https://*.CDN.example.com.",
						],
					})).httpOrigins,
				).toEqual([
					"https://api.example.com",
					"http://example.com:8080",
					"https://*.cdn.example.com",
				]);
				const limit = {
					requests: 1,
					intervalMs: 1_000,
					key: "catalog.test",
					origins: ["https://api.example.com"],
				};
				expect(
					(yield* decodeWith({ httpRateLimits: [limit], httpOrigins: ["https://api.example.com"] }))
						.httpRateLimits,
				).toEqual([limit]);
				expect(
					(yield* decodeWith({
						httpOrigins: ["https://*.example.com"],
						httpRateLimits: [{ ...limit, origins: ["https://api.example.com"] }],
					})).httpOrigins,
				).toEqual(["https://*.example.com"]);
				expect(
					(yield* decodeWith({
						httpOrigins: ["https://*"],
						httpRateLimits: [{ ...limit, origins: ["https://api.example.com"] }],
					})).httpOrigins,
				).toEqual(["https://*"]);
				const unexpectedOrigin =
					"Expected an HTTP(S) URL origin, https://* for every HTTPS host, or one";
				for (const [invalid, message] of [
					[
						{ httpOrigins: ["https://example.com", "HTTPS://EXAMPLE.COM:443"] },
						"Expected unique HTTP(S) URL origins",
					],
					[{ httpOrigins: ["https://example.com/api"] }, unexpectedOrigin],
					[{ httpOrigins: ["ftp://example.com"] }, unexpectedOrigin],
					[{ httpOrigins: ["http://*"] }, unexpectedOrigin],
					[{ httpOrigins: ["https://*.com"] }, unexpectedOrigin],
					[{ httpOrigins: ["https://api.*.example.com"] }, unexpectedOrigin],
					[{ httpOrigins: ["https://*.*.example.com"] }, unexpectedOrigin],
					[
						{ httpRateLimits: [limit] },
						"HTTP rate limit catalog.test names https://api.example.com, which httpOrigins does not list",
					],
					[
						{ httpRateLimits: [limit], httpOrigins: ["https://example.com"] },
						"HTTP rate limit catalog.test names https://api.example.com, which httpOrigins does not list",
					],
				] as const) {
					expect((yield* Effect.flip(decodeWith(invalid))).message).toContain(message);
				}
			}),
		testTimeout,
	);

	it.effect(
		"accepts server URL fields only at the top level of configuration, integration and import schemas",
		() =>
			Effect.gen(function* () {
				const serverField = {
					type: "string",
					label: { key: "test.server" },
					format: { kind: "server-url" },
					description: "Server the person runs",
				} as const;
				const [yank, push] = manifest.integrationProviders;
				const [importSource] = manifest.importSources;
				const withServerFields = (fields: {
					readonly input?: Record<string, unknown>;
					readonly config?: Record<string, unknown>;
					readonly settings?: Record<string, unknown>;
				}) => ({
					...manifest,
					configSchema: {
						...manifest.configSchema,
						fields: { ...manifest.configSchema.fields, ...fields.config },
					},
					integrationProviders: [
						{
							...yank,
							settingsSchema: { fields: { ...yank.settingsSchema.fields, ...fields.settings } },
						},
						push,
					],
					importSources: [
						{
							...importSource,
							inputSchema: {
								...importSource.inputSchema,
								fields: { ...importSource.inputSchema.fields, ...fields.input },
							},
						},
					],
				});
				const decoded = yield* Schema.decodeEffect(PluginManifest)(
					withServerFields({
						input: { apiUrl: serverField },
						config: { server: serverField },
						settings: { baseUrl: serverField },
					}),
				);
				const provider = decoded.scripts.find((script) => script.kind === "provider");
				assert(provider?.kind === "provider");
				const feeds = { ...provider, httpOrigins: ["https://*"] };
				expect(
					pluginNetworkAccess({
						...decoded,
						httpOrigins: ["https://api.example.com"],
						scripts: [...decoded.scripts.filter((script) => script !== provider), feeds],
					}),
				).toEqual({
					origins: ["https://api.example.com"],
					scriptOrigins: { [provider.slug]: ["https://*"] },
					serverUrlFields: {
						config: ["server"],
						importSources: { "import.test": ["apiUrl"] },
						integrationProviders: { "integration.yank": ["baseUrl"] },
					},
				});
				const preset = "Server URL string properties cannot define a default value or suggestions";
				const elsewhere =
					"Server URL fields are only supported by plugin config, integration provider settings, and import input schemas";
				for (const [invalid, message] of [
					[
						withServerFields({
							settings: { baseUrl: { ...serverField, defaultValue: "https://a.example" } },
						}),
						preset,
					],
					[
						withServerFields({
							settings: { baseUrl: { ...serverField, suggestions: ["https://a.example"] } },
						}),
						preset,
					],
					[
						withServerFields({
							settings: {
								servers: {
									type: "array",
									items: serverField,
									description: "Servers",
									label: { key: "test.servers" },
								},
							},
						}),
						"Server URL fields must be top-level string fields",
					],
					[{ ...manifest, userSettingsSchema: { fields: { server: serverField } } }, elsewhere],
					[
						{
							...manifest,
							entitySchemas: manifest.entitySchemas.map((schema) => ({
								...schema,
								propertiesSchema: { fields: { server: serverField } },
							})),
						},
						elsewhere,
					],
				] as const) {
					expect(
						(yield* Effect.flip(Schema.decodeEffect(PluginManifest)(invalid))).message,
					).toContain(message);
				}
			}),
		testTimeout,
	);

	it.effect(
		"rejects excess properties throughout the manifest",
		() =>
			Effect.gen(function* () {
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						metadata: { ...manifest.metadata, unsupported: true },
					}),
				);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						providers: [
							{
								...manifest.providers[0],
								information: { ...manifest.providers[0].information, unsupported: true },
							},
						],
					}),
				);
			}),
		testTimeout,
	);

	it.effect(
		"decodes optional entity merge identity properties",
		() =>
			Effect.gen(function* () {
				const decoded = yield* Schema.decodeEffect(PluginManifest)({
					...manifest,
					entitySchemas: [
						{
							icon: "box",
							eventSchemas: [],
							slug: "entity.test",
							name: { key: "test.entity" },
							mergeIdentityProperties: ["kind"],
							propertiesSchema: {
								fields: {
									kind: { type: "string", description: "Entity kind", label: { key: "test.kind" } },
								},
							},
						},
					],
				});

				expect(decoded.entitySchemas[0]?.mergeIdentityProperties).toEqual(["kind"]);
			}),
		testTimeout,
	);

	it.effect(
		"accepts a restriction on a boolean property and rejects any other",
		() =>
			Effect.gen(function* () {
				expect(
					(yield* Schema.decodeUnknownEffect(PluginManifest)(
						withRestriction({ property: "adult", retainedProperties: ["year"] }),
					)).entitySchemas[0]?.restriction,
				).toEqual({
					property: "adult",
					retainedProperties: ["year"],
					label: { key: "test.restricted" },
				});
				for (const restriction of [
					{ property: "title" },
					{ property: "missing" },
					{ property: "adult", retainedProperties: ["adult"] },
					{ property: "adult", retainedProperties: ["missing"] },
				]) {
					yield* Effect.flip(
						Schema.decodeUnknownEffect(PluginManifest)(withRestriction(restriction)),
					);
				}
			}),
		testTimeout,
	);

	it.effect(
		"accepts editors naming relationships at their schema and rejects others",
		() =>
			Effect.gen(function* () {
				const target = {
					icon: "box",
					eventSchemas: [],
					slug: "target.test",
					name: { key: "test.target" },
					propertiesSchema: { fields: {} },
				};
				const withEditor = (
					relationships: readonly DeclaredEditorRelationship[],
					targetRelationships: readonly DeclaredEditorRelationship[] = [],
				) => ({
					...manifest,
					entitySchemas: [
						{ ...manifest.entitySchemas[0], editor: { relationships } },
						{ ...target, editor: { deletable: true, relationships: targetRelationships } },
					],
					relationshipSchemas: [
						editorRelationship("entity-targets", "entity.test"),
						editorRelationship("target-links", "target.test"),
						editorRelationship("loose-targets", null),
					],
				});

				const decoded = yield* Schema.decodeEffect(PluginManifest)(
					withEditor([outgoing("entity-targets")], [incoming("entity-targets")]),
				);
				expect(
					(yield* Schema.decodeEffect(PluginManifest)(
						withEditor([], [{ direction: "parent", slug: "entity-targets" }]),
					)).entitySchemas[1]?.editor?.relationships,
				).toEqual([{ direction: "parent", slug: "entity-targets" }]);
				expect(decoded.entitySchemas[0]?.editor).toEqual({
					relationships: [outgoing("entity-targets")],
				});
				expect(decoded.entitySchemas[1]?.editor).toEqual({
					deletable: true,
					relationships: [incoming("entity-targets")],
				});
				expect(
					(yield* Schema.decodeEffect(PluginManifest)(withEditor([]))).entitySchemas[0]?.editor,
				).toEqual({ relationships: [] });
				for (const relationships of [
					[outgoing("undeclared")],
					[outgoing("target-links")],
					[outgoing("loose-targets")],
					[incoming("entity-targets")],
					[outgoing("entity-targets"), outgoing("entity-targets")],
					[outgoing("")],
				]) {
					yield* Effect.flip(Schema.decodeEffect(PluginManifest)(withEditor(relationships)));
				}
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)(withEditor([], [outgoing("entity-targets")])),
				);
			}),
		testTimeout,
	);

	it.effect(
		"decodes optional entity entity-user-data restrictions with permissive absence",
		() =>
			Effect.gen(function* () {
				const decoded = yield* Schema.decodeEffect(PluginManifest)({
					...manifest,
					entitySchemas: [
						{
							icon: "box",
							eventSchemas: [],
							slug: "protected-entity",
							propertiesSchema: { fields: {} },
							name: { key: "test.protected-entity" },
							userState: { deniedOperations: ["clear", "merge"] },
						},
						{
							icon: "box",
							eventSchemas: [],
							slug: "entity.test",
							name: { key: "test.entity" },
							propertiesSchema: { fields: {} },
						},
					],
				});

				expect(decoded.entitySchemas[0]?.userState?.deniedOperations).toEqual(["clear", "merge"]);
				expect(decoded.entitySchemas[1]?.userState).toBeUndefined();
			}),
		testTimeout,
	);

	it.effect(
		"requires signal notification hook references",
		() =>
			Effect.gen(function* () {
				const signalSchema = manifest.signalSchemas[0];
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						signalSchemas: [{ ...signalSchema, notificationHookSlug: undefined }],
					}),
				);
			}),
		testTimeout,
	);

	it.effect(
		"rejects notification references that do not name a declared signal hook",
		() =>
			Effect.gen(function* () {
				const signalSchema = manifest.signalSchemas[0];
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						signalSchemas: [{ ...signalSchema, notificationHookSlug: "automation.test" }],
					}),
				);
			}),
		testTimeout,
	);

	it.effect(
		"accepts direct scripts and rejects kinds outside the v1 contract",
		() =>
			Effect.gen(function* () {
				const customScript = (yield* Schema.decodeEffect(PluginManifest)(manifest)).scripts[3];
				assert(customScript);
				expect(customScript).toMatchObject({ kind: "operation", slug: "provider.test.preload" });
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({ ...manifest, capabilities: [] }),
				);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						scripts: [{ ...manifest.scripts[0], kind: "legacy" }],
					}),
				);
			}),
		testTimeout,
	);

	it.effect(
		"requires unique user bootstrap entries targeting direct scripts in the same package",
		() =>
			Effect.gen(function* () {
				const entry = manifest.userBootstrap[0];
				assert(entry);
				expect((yield* Schema.decodeEffect(PluginManifest)(manifest)).userBootstrap).toEqual([
					entry,
				]);
				for (const userBootstrap of [
					[{ ...entry }, { ...entry }],
					[{ ...entry, scriptSlug: "missing.script" }],
					[{ ...entry, scriptSlug: "automation.test" }],
				]) {
					yield* Effect.flip(Schema.decodeEffect(PluginManifest)({ ...manifest, userBootstrap }));
				}
			}),
		testTimeout,
	);

	it.effect(
		"requires a matching numeric input and an explicit option projection",
		() =>
			Effect.gen(function* () {
				const source = queryDocument.queries.entities;
				const selection = {
					...source,
					output: {
						...source.output,
						fields: ["id", "name", "unit"].map((key) => ({
							key,
							expr: { field: key, type: "column", tableAlias: "entity" },
						})),
					},
				};
				const queries = {
					options: {
						kind: "document",
						title: "Options",
						description: "Choose a sensor",
						document: { queries: { choices: selection } },
					},
				};
				const numericAction = { rows: "choices", query: "options", title: { key: "test.record" } };
				const required = ["value", "optionId", "occurredAt", "submissionId", "submittedAt"];
				const input = {
					required,
					type: "object",
					properties: Object.fromEntries(
						required.map((key) => [key, { type: key === "value" ? "number" : "string" }]),
					),
				};
				const operation = { ...operations[0], input, numericAction };
				const decode = (candidate: unknown) =>
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						queries,
						operations: [candidate],
					});
				yield* decode(operation);
				yield* Effect.flip(decode({ ...operation, input: operations[0].input }));
				yield* Effect.flip(
					decode({ ...operation, numericAction: { ...numericAction, rows: "missing" } }),
				);
				yield* Effect.flip(
					decode({ ...operation, numericAction: { ...numericAction, query: "missing" } }),
				);
			}),
		testTimeout,
	);

	it.effect(
		"accepts operation scripts and validates operation declarations",
		() =>
			Effect.gen(function* () {
				const operation = manifest.operations[0];
				const operationScript = (yield* Schema.decodeEffect(PluginManifest)(manifest)).scripts[1];
				assert(operationScript);
				expect(operationScript.kind).toBe("operation");
				expect(operation).toMatchObject({ auth: "user", demoAccess: "allowed" });
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						operations: [{ ...operation, demoAccess: undefined }],
					}),
				);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						operations: [{ ...operation, demoAccess: "invalid" }],
					}),
				);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						operations: [{ ...operation, auth: "integration", demoAccess: "allowed" }],
					}),
				);
				expect(
					(yield* Schema.decodeEffect(PluginManifest)({
						...manifest,
						operations: [
							{
								auth: "integration",
								slug: operation.slug,
								input: operation.input,
								hints: operation.hints,
								output: operation.output,
								title: "Fixture operation",
								scriptSlug: operation.scriptSlug,
								description: operation.description,
							},
						],
					})).operations[0],
				).not.toHaveProperty("demoAccess");
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						operations: [{ ...operation, slug: "Invalid/Slug" }],
					}),
				);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						operations: [{ ...operation, auth: "public" }],
					}),
				);
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						operations: [{ ...operation, description: "" }],
					}),
				);
			}),
		testTimeout,
	);

	it.effect(
		"accepts workflow declarations only for capability-free workflow scripts",
		() =>
			Effect.gen(function* () {
				const workflow = manifest.workflows[0];
				const workflowScript = manifest.scripts[4];
				expect(workflowScript.kind).toBe("workflow");
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						workflows: [{ ...workflow, scriptSlug: manifest.scripts[1].slug }],
					}),
				);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						scripts: [
							...manifest.scripts.slice(0, 4),
							{ ...workflowScript, capabilities: ["httpCall"] },
						],
					}),
				);
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						workflows: [...manifest.workflows, { ...workflow }],
					}),
				);
			}),
		testTimeout,
	);

	it.effect(
		"enforces sandbox script manifest constraints",
		() =>
			Effect.gen(function* () {
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						scripts: [{ ...manifest.scripts[0], slug: "Invalid/Slug" }],
					}),
				);
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						scripts: [{ ...manifest.scripts[0], requiredPluginConfigKeys: [""] }],
					}),
				);
			}),
		testTimeout,
	);

	it.effect(
		"restricts plugin config schemas to environment-safe top-level fields",
		() =>
			Effect.gen(function* () {
				for (const configSchema of [
					{ ...manifest.configSchema, unknownKeys: "strip" },
					{ ...manifest.configSchema, rules: [] },
					{
						...manifest.configSchema,
						fields: {
							...manifest.configSchema.fields,
							value: {
								type: "string",
								translatable: true,
								label: { key: "test.value" },
								description: "A translated value",
							},
						},
					},
					{
						...manifest.configSchema,
						fields: {
							...manifest.configSchema.fields,
							value: {
								type: "number",
								label: { key: "test.value" },
								description: "A normalized value",
								normalize: { round: { scale: 1 } },
							},
						},
					},
				]) {
					yield* Effect.flip(
						Schema.decodeUnknownEffect(PluginManifest)({ ...manifest, configSchema }),
					);
				}

				for (const field of [
					{ type: "date", description: "A date value", label: { key: "test.value" } },
					{ type: "datetime", label: { key: "test.value" }, description: "A datetime value" },
					{
						type: "enum-array",
						label: { key: "test.value" },
						description: "An enum array value",
						choices: { kind: "static", values: [{ value: "one" }] },
					},
					{
						type: "array",
						label: { key: "test.value" },
						description: "An array value",
						items: { type: "string", description: "An item", label: { key: "test.item" } },
					},
					{
						type: "object",
						properties: {},
						label: { key: "test.value" },
						description: "An object value",
					},
				]) {
					yield* Effect.flip(
						Schema.decodeUnknownEffect(PluginManifest)({
							...manifest,
							configSchema: {
								...manifest.configSchema,
								fields: { ...manifest.configSchema.fields, value: field },
							},
						}),
					);
				}
			}),
		testTimeout,
	);

	it.effect(
		"requires declared plugin config keys to exist in the config schema",
		() =>
			Effect.gen(function* () {
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						scripts: [
							{ ...manifest.scripts[0], requiredPluginConfigKeys: ["MISSING_KEY"] },
							...manifest.scripts.slice(1),
						],
					}),
				);
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						importSources: [
							{
								...manifest.importSources[0],
								plan: { selections: { missing: { value: "missing" } } },
							},
						],
					}),
				);
			}),
		testTimeout,
	);

	it.effect(
		"rejects plugin config keys that normalize to the same environment variable",
		() =>
			Effect.flip(
				Schema.decodeEffect(PluginManifest)({
					...manifest,
					importSources: [],
					scripts: manifest.scripts.map((script) => ({ ...script, requiredPluginConfigKeys: [] })),
					configSchema: {
						unknownKeys: "strict",
						fields: {
							api_token: { type: "string", description: "Token", label: { key: "test.api-token" } },
							"api-token": {
								type: "string",
								description: "Token",
								label: { key: "test.api-token" },
							},
						},
					},
				}),
			),
		testTimeout,
	);

	it.effect(
		"rejects duplicate script slugs within and across script kinds",
		() =>
			Effect.gen(function* () {
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						scripts: [...manifest.scripts, { ...manifest.scripts[0] }],
					}),
				);
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						scripts: [
							...manifest.scripts,
							{ ...manifest.scripts[1], slug: manifest.scripts[0].slug },
						],
					}),
				);
			}),
		testTimeout,
	);

	it.effect(
		"accepts dynamic search choices only with a search-options operation",
		() =>
			Effect.gen(function* () {
				const dynamicSearchOptions = {
					...providerScript.searchOptionsSchema,
					fields: {
						...providerScript.searchOptionsSchema.fields,
						status: {
							type: "enum" as const,
							description: "Status",
							label: { key: "test.status" },
							choices: { source: "statuses", kind: "dynamic" as const },
						},
					},
				};
				const withSearchOptions = ["details", "search", "search-options"];

				expect(
					yield* Schema.decodeEffect(PluginManifest)(
						withProviderScript({
							providerOperations: withSearchOptions,
							searchOptionsSchema: dynamicSearchOptions,
						}),
					),
				).toBeTruthy();
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)(
						withProviderScript({ searchOptionsSchema: dynamicSearchOptions }),
					),
				);
				expect(
					yield* Schema.decodeEffect(PluginManifest)(
						withProviderScript({ providerOperations: withSearchOptions }),
					),
				).toBeTruthy();
			}),
		testTimeout,
	);

	it.effect(
		"strictly validates providers and their one script each",
		() =>
			Effect.gen(function* () {
				const provider = manifest.providers[0];
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						providers: [{ ...provider, rootEntitySchemaSlug: undefined }],
					}),
				);
				for (const fields of [
					{ providerOperations: ["search"], searchOptionsSchema: undefined },
					{ searchOptionsSchema: undefined, providerOperations: ["details", "details"] },
					{ providerOperations: ["details"] },
					{ slug: "missing.provider" },
					{ kind: "operation" },
				]) {
					yield* Effect.flip(Schema.decodeEffect(PluginManifest)(withProviderScript(fields)));
				}
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						providers: [...manifest.providers, provider],
					}),
				);
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						scripts: manifest.scripts.filter(({ slug }) => slug !== providerScript.slug),
					}),
				);
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						scripts: [...manifest.scripts, providerScript],
					}),
				);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						scripts: [{ ...manifest.scripts[0], providerOperations: ["details"] }],
					}),
				);
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						providers: [...manifest.providers, { ...provider, slug: "provider.other" }],
					}),
				);
				expect(
					yield* Schema.decodeEffect(PluginManifest)({
						...manifest,
						providers: [...manifest.providers, { ...provider, slug: "provider.other" }],
						scripts: [
							...manifest.scripts,
							{ ...providerScript, slug: "provider.other", name: "provider.other" },
						],
					}),
				).toBeTruthy();
			}),
		testTimeout,
	);

	it.effect(
		"rejects removed provider links and aliases",
		() =>
			Effect.gen(function* () {
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						bindings: {
							schemaProviderLinks: [{ providerSlug: "missing", entitySchemaSlug: "entity.test" }],
						},
					}),
				);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						bindings: {
							schemaProviderLinks: [
								{ scriptSlug: "provider.test", entitySchemaSlug: "entity.test" },
							],
						},
					}),
				);
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)(
						withProviderScript({ providerInformation: { source: "Old source" } }),
					),
				);
			}),
		testTimeout,
	);

	it.effect(
		"requires hooks to reference existing automation scripts",
		() =>
			Effect.gen(function* () {
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						hooks: [{ ...manifest.hooks[0], scriptSlug: "missing.script" }],
					}),
				);
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						hooks: [{ ...manifest.hooks[0], scriptSlug: "provider.test.details" }],
					}),
				);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						bindings: {
							eventAutomations: [],
							entityAutomations: [],
							signalAutomations: [],
							relationshipAutomations: [],
							providerEntityImportAutomations: [],
						},
					}),
				);
			}),
		testTimeout,
	);

	it.effect(
		"strictly validates cron declarations",
		() =>
			Effect.gen(function* () {
				const cron = manifest.crons[0];
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						crons: [{ ...cron, slug: "Invalid/Slug" }],
					}),
				);
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						crons: [
							{
								slug: cron.slug,
								schedule: cron.schedule,
								scriptSlug: "missing.script",
								description: cron.description,
							},
						],
					}),
				);
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						crons: [{ ...cron, schedule: { cron: "" } }],
					}),
				);
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						crons: [{ ...cron, scriptSlug: "Invalid/Slug" }],
					}),
				);
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						crons: [{ ...cron, description: " " }],
					}),
				);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						crons: [{ ...cron, timezone: "UTC" }],
					}),
				);
			}),
		testTimeout,
	);

	it.effect(
		"discriminates integration providers on their lot",
		() =>
			Effect.gen(function* () {
				const [yank, push] = manifest.integrationProviders;
				const decoded = yield* Schema.decodeEffect(PluginManifest)({
					...manifest,
					integrationProviders: [yank, push],
				});
				const sink = yield* Schema.decodeEffect(PluginManifest)({
					...manifest,
					integrationProviders: [{ ...yank, lot: "sink", slug: "integration.sink" }, push],
				});

				expect(decoded.integrationProviders[0]).toMatchObject({
					lot: "yank",
					scriptSlug: "automation.test",
				});
				expect(sink.integrationProviders[0]).toMatchObject({
					lot: "sink",
					scriptSlug: "automation.test",
				});
				expect(sink.integrationProviders[1]).not.toHaveProperty("scriptSlug");
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						integrationProviders: [yank, { ...push, scriptSlug: "automation.test" }],
					}),
				);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						integrationProviders: [{ ...yank, scriptSlug: undefined }, push],
					}),
				);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						integrationProviders: [{ ...yank, lot: "webhook" }, push],
					}),
				);
			}),
		testTimeout,
	);

	it.effect(
		"strictly validates integration provider declarations",
		() =>
			Effect.gen(function* () {
				const [yank, push] = manifest.integrationProviders;
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						integrationProviders: [yank, push, { ...push }],
					}),
				);
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						integrationProviders: [{ ...yank, scriptSlug: "missing.script" }, push],
					}),
				);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						integrationProviders: [{ ...yank, description: "Yank test data" }, push],
					}),
				);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...manifest,
						integrationProviders: [{ ...yank, webhookPath: "/hook" }, push],
					}),
				);
			}),
		testTimeout,
	);

	it.effect(
		"validates OAuth providers and the integration settings that reference them",
		() =>
			Effect.gen(function* () {
				const [yank, push] = manifest.integrationProviders;
				const oauthProvider = {
					pkce: "S256",
					slug: "account",
					name: { key: "test.account" },
					scopes: ["user-read-history"],
					clientIdConfigKey: "CLIENT_ID",
					clientSecretConfigKey: "TEST_KEY",
					accessTokenLifetimeSeconds: 31_536_000,
					tokenEndpointAuth: "client_secret_basic",
					tokenUrl: "https://accounts.example.com/api/token",
					authorizeUrl: "https://accounts.example.com/authorize?show_dialog=true",
				} as const;
				const accountField = {
					type: "string",
					description: "Linked account",
					label: { key: "test.account" },
					format: { provider: "account", kind: "oauth-connection" },
				} as const;
				const withOAuth = (
					overrides: {
						readonly provider?: Record<string, unknown>;
						readonly settingsFields?: Record<string, unknown>;
					} = {},
				) => ({
					...manifest,
					httpOrigins: ["https://accounts.example.com"],
					oauthProviders: [{ ...oauthProvider, ...overrides.provider }],
					integrationProviders: [
						{
							...yank,
							settingsSchema: { fields: overrides.settingsFields ?? { account: accountField } },
						},
						push,
					],
					configSchema: {
						...manifest.configSchema,
						fields: {
							...manifest.configSchema.fields,
							CLIENT_ID: {
								type: "string",
								description: "OAuth client ID",
								label: { key: "test.client-id" },
							},
						},
					},
				});

				expect(
					(yield* Schema.decodeUnknownEffect(PluginManifest)(withOAuth())).oauthProviders,
				).toEqual([oauthProvider]);
				expect(
					(yield* Schema.decodeUnknownEffect(PluginManifest)(
						withOAuth({ provider: { pkce: "none" } }),
					)).oauthProviders?.[0]?.pkce,
				).toBe("none");
				for (const invalid of [
					withOAuth({ provider: { tokenUrl: "http://accounts.example.com/api/token" } }),
					withOAuth({ provider: { pkce: undefined } }),
					withOAuth({ provider: { pkce: "plain" } }),
					withOAuth({ provider: { accessTokenLifetimeSeconds: 0 } }),
					withOAuth({ provider: { accessTokenLifetimeSeconds: 1.5 } }),
					withOAuth({ provider: { accessTokenLifetimeSeconds: Number.MAX_SAFE_INTEGER + 1 } }),
					withOAuth({
						provider: { authorizeUrl: "https://accounts.example.com/authorize?state=x" },
					}),
					withOAuth({
						provider: { authorizeUrl: "https://user:pass@accounts.example.com/authorize" },
					}),
					withOAuth({ provider: { scopes: ["two scopes"] } }),
					withOAuth({ provider: { clientSecretConfigKey: "CLIENT_ID" } }),
					withOAuth({ provider: { clientIdConfigKey: "MISSING" } }),
					withOAuth({ provider: { tokenEndpointAuth: "none" } }),
					withOAuth({
						settingsFields: {
							account: {
								...accountField,
								format: { provider: "missing", kind: "oauth-connection" },
							},
						},
					}),
					withOAuth({
						settingsFields: { account: { ...accountField, defaultValue: "connection" } },
					}),
					withOAuth({
						settingsFields: {
							nested: {
								type: "object",
								description: "Nested",
								label: { key: "test.nested" },
								properties: { account: accountField },
							},
						},
					}),
					{ ...withOAuth(), oauthProviders: [oauthProvider, oauthProvider] },
					{
						...withOAuth(),
						importSources: [
							{
								...manifest.importSources[0],
								inputSchema: {
									unknownKeys: "strict",
									fields: {
										...manifest.importSources[0].inputSchema.fields,
										account: accountField,
									},
								},
							},
						],
					},
					{
						...withOAuth(),
						signalSchemas: [
							{
								...manifest.signalSchemas[0],
								propertiesSchema: { fields: { account: accountField } },
							},
						],
					},
				]) {
					yield* Effect.flip(Schema.decodeUnknownEffect(PluginManifest)(invalid));
				}
				expect(
					(yield* Effect.flip(
						Schema.decodeUnknownEffect(PluginManifest)({
							...withOAuth(),
							httpOrigins: ["https://example.com"],
						}),
					)).message,
				).toContain(
					`OAuth provider ${oauthProvider.slug} has a token URL whose origin httpOrigins does not list`,
				);
			}),
		testTimeout,
	);

	it.effect(
		"strictly validates schema-driven import source declarations",
		() =>
			Effect.gen(function* () {
				const importSource = manifest.importSources[0];
				const decoded = yield* Schema.decodeEffect(PluginManifest)(manifest);
				expect(decoded.importSources[0]).toMatchObject({
					slug: "import.test",
					workflowSlug: "refresh.workflow",
					exportHelp: { docsUrl: "https://example.com/export" },
					inputSchema: {
						unknownKeys: "strict",
						fields: { file: { format: { kind: "upload", allowedFileExtensions: ["json"] } } },
					},
				});

				for (const source of [
					{ ...importSource, workflowSlug: "missing.workflow" },
					{ ...importSource, workflowSlug: "workflow.test" },
					{ ...importSource, input: "file" },
					{ ...importSource, lot: "single" },
					{ ...importSource, artifacts: [] },
					{ ...importSource, exportHelp: {} },
					{ ...importSource, maxFileSizeBytes: 1024 },
				]) {
					yield* Effect.flip(
						Schema.decodeEffect(PluginManifest)({ ...manifest, importSources: [source] }),
					);
				}

				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						importSources: [importSource, { ...importSource }],
					}),
				);
			}),
		testTimeout,
	);

	it.effect(
		"requires strict import inputs with resolved choices and only top-level uploads",
		() =>
			Effect.gen(function* () {
				const importSource = manifest.importSources[0];
				const nestedUpload = {
					type: "object",
					description: "Import options",
					label: { key: "test.options" },
					properties: {
						file: {
							type: "string",
							description: "Import file",
							label: { key: "test.file" },
							format: { kind: "upload", allowedFileExtensions: ["json"] },
						},
					},
				};
				const dynamicChoice = {
					type: "enum",
					description: "Import account",
					label: { key: "test.account" },
					choices: { kind: "dynamic", source: "accounts" },
				};

				for (const inputSchema of [
					{ fields: {} },
					{ fields: {}, unknownKeys: "strip" },
					{ unknownKeys: "strict", fields: { options: nestedUpload } },
					{ unknownKeys: "strict", fields: { account: dynamicChoice } },
				]) {
					yield* Effect.flip(
						Schema.decodeUnknownEffect(PluginManifest)({
							...manifest,
							importSources: [{ ...importSource, inputSchema }],
						}),
					);
				}
			}),
		testTimeout,
	);

	it.effect(
		"rejects upload fields in non-import plugin schemas",
		() =>
			Effect.gen(function* () {
				const uploadSchema = {
					fields: {
						options: {
							type: "object",
							description: "Options",
							label: { key: "test.options" },
							properties: {
								file: {
									type: "string",
									description: "File",
									label: { key: "test.file" },
									format: { kind: "upload", allowedFileExtensions: ["json"] },
								},
							},
						},
					},
				};
				const entitySchema = {
					icon: "box",
					slug: "entity",
					eventSchemas: [],
					name: { key: "test.entity" },
					propertiesSchema: { fields: {} },
				};
				const eventSchema = {
					slug: "event",
					name: { key: "test.event" },
					propertiesSchema: uploadSchema,
				};
				const relationshipSchema = {
					slug: "relationship",
					sourceEntitySchemaSlug: null,
					targetEntitySchemaSlug: null,
					propertiesSchema: uploadSchema,
					name: { key: "test.relationship" },
				};
				const integrationProvider = manifest.integrationProviders[0];

				for (const candidate of [
					{
						...manifest,
						entitySchemas: [
							...manifest.entitySchemas,
							{ ...entitySchema, propertiesSchema: uploadSchema },
						],
					},
					{
						...manifest,
						entitySchemas: [
							...manifest.entitySchemas,
							{ ...entitySchema, eventSchemas: [eventSchema] },
						],
					},
					{
						...manifest,
						signalSchemas: [{ ...manifest.signalSchemas[0], propertiesSchema: uploadSchema }],
					},
					{ ...manifest, relationshipSchemas: [relationshipSchema] },
					{
						...manifest,
						configSchema: {
							unknownKeys: "strict",
							fields: { file: uploadSchema.fields.options.properties.file },
						},
					},
					{
						...manifest,
						integrationProviders: [
							{ ...integrationProvider, settingsSchema: uploadSchema },
							manifest.integrationProviders[1],
						],
					},
					withProviderScript({ searchOptionsSchema: uploadSchema }),
				]) {
					yield* Effect.flip(Schema.decodeUnknownEffect(PluginManifest)(candidate));
				}
			}),
		testTimeout,
	);
});

const withSources = (calendarSources: ReadonlyArray<unknown>) => ({ ...manifest, calendarSources });

const label = (key: string) => ({ key: `test.${key}` });

describe("manifest texts", () => {
	it("lists browse labels and table column labels", () => {
		const [entitySchema] = authoredManifest.entitySchemas;
		const paths = manifestTexts({
			...manifest,
			entitySchemas: [
				{
					...entitySchema,
					browse: {
						fields: [
							{
								type: "enum",
								key: "rating",
								kind: "value",
								label: label("rating"),
								expression: { value: "high", type: "literal" },
								choices: [{ value: "high", label: label("high") }],
								sort: {
									label: label("rating"),
									defaultDirection: "desc",
									ascending: label("lowest"),
									descending: label("highest"),
								},
							},
						],
					},
				},
			],
		}).map(({ path }) => path);
		expect(
			paths.filter((path) => path.includes(".browse.") || path.includes(".settings.")),
		).toEqual([
			"entitySchemas.entity.test.browse.fields.rating.label",
			"entitySchemas.entity.test.browse.fields.rating.choices.high.label",
			"entitySchemas.entity.test.browse.fields.rating.sort.label",
			"entitySchemas.entity.test.browse.fields.rating.sort.ascending",
			"entitySchemas.entity.test.browse.fields.rating.sort.descending",
			"savedViews.all-entities.settings.columns.title.label",
		]);
	});

	it("lists property labels, hints and choice labels but not kernel messages", () => {
		const [entitySchema] = authoredManifest.entitySchemas;
		const paths = manifestTexts({
			...manifest,
			entitySchemas: [
				{
					...entitySchema,
					propertiesSchema: {
						fields: {
							tags: {
								type: "array",
								description: "Tags",
								label: kernelMessage("definition.property.item"),
								items: { type: "string", description: "Tag", label: label("tag") },
							},
							kind: {
								type: "enum",
								description: "Kind",
								label: label("kind"),
								hint: label("kind-hint"),
								choices: { kind: "static", values: [{ value: "one", label: label("one") }] },
							},
						},
					},
				},
			],
		}).map(({ path }) => path);
		expect(paths.filter((path) => path.startsWith("entitySchemas.entity.test.properties"))).toEqual(
			[
				"entitySchemas.entity.test.propertiesSchema.fields.tags.items.label",
				"entitySchemas.entity.test.propertiesSchema.fields.kind.label",
				"entitySchemas.entity.test.propertiesSchema.fields.kind.hint",
				"entitySchemas.entity.test.propertiesSchema.fields.kind.choices.one.label",
			],
		);
	});

	it("lists every display text with its path and rejects plain strings", () => {
		const texts = manifestTexts(manifest);
		expect(texts.map(({ path }) => path)).toContain("metadata.name");
		expect(texts.map(({ path }) => path)).toContain("metadata.description");
		expect(texts.find(({ path }) => path === "metadata.name")?.text).toEqual(
			authoredManifest.metadata.name,
		);
		expect(
			Result.isFailure(
				Schema.decodeUnknownResult(PluginManifest)({
					...manifest,
					metadata: { ...manifest.metadata, name: "Plain name" },
				}),
			),
		).toBe(true);
	});
});

describe("collection pages", () => {
	it("substitutes only the collection route segment", () => {
		expect(collectionPagePath("/collections/$collectionId/related", "a/b c")).toBe(
			"/collections/a%2Fb%20c/related",
		);
		expect(collectionPagePath("/$collectionIds/$collectionId", "id")).toBe("/$collectionIds/id");
	});
});

describe("calendar sources", () => {
	const calendarSource = {
		icon: "calendar",
		precision: "date",
		startAt: "startAt",
		slug: "entity-dates",
		name: { key: "test.entity-dates" },
		caption: { params: { title: "caption" }, text: { key: "test.entity-dates.caption" } },
		subject: {
			entityAlias: "entity",
			schemas: [{ owner: { kind: "self" }, slug: EntitySchemaSlug.make("entity.test") }],
		},
		query: {
			from: { alias: "entity", table: "entity" },
			output: {
				type: "rows",
				fields: [
					{ key: "startAt", expr: { type: "column", field: "createdAt", tableAlias: "entity" } },
					{ key: "caption", expr: { field: "name", type: "column", tableAlias: "entity" } },
				],
			},
		},
	} as const;

	it.effect(
		"decodes declared sources and keeps manifests without sources valid",
		() =>
			Effect.gen(function* () {
				expect(
					(yield* Schema.decodeEffect(PluginManifest)(manifest)).calendarSources,
				).toBeUndefined();
				expect(
					(yield* Schema.decodeUnknownEffect(PluginManifest)(withSources([calendarSource])))
						.calendarSources,
				).toEqual([calendarSource]);
				expect(
					definePlugin({ ...authoredManifest, calendarSources: [calendarSource] }).calendarSources,
				).toEqual([calendarSource]);
			}),
		testTimeout,
	);

	it.effect(
		"rejects named fields the query does not project",
		() =>
			Effect.gen(function* () {
				for (const override of [
					{ startAt: "missing" },
					{ art: "missing" },
					{ done: "missing" },
					{ caption: { ...calendarSource.caption, params: { title: "missing" } } },
				]) {
					yield* Effect.flip(
						Schema.decodeUnknownEffect(PluginManifest)(
							withSources([{ ...calendarSource, ...override }]),
						),
					);
				}
			}),
		testTimeout,
	);

	it("lists the caption text with the arguments its message must declare", () => {
		expect(
			manifestTexts({ ...manifest, calendarSources: [calendarSource] }).find(
				({ path }) => path === "calendarSources.entity-dates.caption.text",
			),
		).toEqual({
			arguments: ["title"],
			text: calendarSource.caption.text,
			path: "calendarSources.entity-dates.caption.text",
		});
	});

	it.effect(
		"rejects a subject alias that is not in the query",
		() =>
			Effect.flip(
				Schema.decodeUnknownEffect(PluginManifest)(
					withSources([
						{ ...calendarSource, subject: { ...calendarSource.subject, entityAlias: "other" } },
					]),
				),
			),
		testTimeout,
	);

	it.effect(
		"rejects duplicate source slugs",
		() =>
			Effect.gen(function* () {
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)(withSources([calendarSource, calendarSource])),
				);
				expect(
					Result.isSuccess(
						Schema.decodeUnknownResult(PluginManifest)(
							withSources([calendarSource, { ...calendarSource, slug: "other-dates" }]),
						),
					),
				).toBe(true);
			}),
		testTimeout,
	);

	it.effect(
		"rejects authored ordering, pagination, and cursors",
		() =>
			Effect.gen(function* () {
				for (const output of [
					{ orderBy: [] },
					{ pagination: { limit: 20 } },
					{ pagination: { limit: 20, after: "cursor" } },
				]) {
					yield* Effect.flip(
						Schema.decodeUnknownEffect(PluginManifest)(
							withSources([
								{
									...calendarSource,
									query: {
										...calendarSource.query,
										output: { ...calendarSource.query.output, ...output },
									},
								},
							]),
						),
					);
				}
			}),
		testTimeout,
	);

	it.effect(
		"rejects unknown precisions and other output kinds",
		() =>
			Effect.gen(function* () {
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)(
						withSources([{ ...calendarSource, precision: "week" }]),
					),
				);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)(
						withSources([
							{
								...calendarSource,
								query: {
									...calendarSource.query,
									output: {
										type: "aggregate",
										measures: [{ key: "count", aggregation: { function: "count" } }],
									},
								},
							},
						]),
					),
				);
			}),
		testTimeout,
	);
});

const withSchedules = (signalSchedules: ReadonlyArray<unknown>) => ({
	...manifest,
	signalSchedules,
});

describe("signal schedules", () => {
	const schedule = {
		dueAt: "dueAt",
		precision: "date",
		slug: "entity-due",
		signal: "test.signal",
		occurrence: "occurrence",
		properties: { entityName: "name" },
		subject: {
			entityAlias: "entity",
			schemas: [{ owner: { kind: "self" }, slug: EntitySchemaSlug.make("entity.test") }],
		},
		query: {
			from: { alias: "entity", table: "entity" },
			output: {
				type: "rows",
				fields: [
					{ key: "dueAt", expr: { type: "column", field: "createdAt", tableAlias: "entity" } },
					{ key: "occurrence", expr: { field: "id", type: "column", tableAlias: "entity" } },
					{ key: "name", expr: { field: "name", type: "column", tableAlias: "entity" } },
				],
			},
		},
	} as const;

	it.effect(
		"decodes schedules over projected fields of an actor signal",
		() =>
			Effect.gen(function* () {
				expect(
					(yield* Schema.decodeUnknownEffect(PluginManifest)(
						withSchedules([{ ...schedule, delayDays: 7, entitlement: "pro" }]),
					)).signalSchedules,
				).toEqual<unknown>([{ ...schedule, delayDays: 7, entitlement: "pro" }]);
			}),
		testTimeout,
	);

	it.effect(
		"rejects unprojected fields, foreign subjects, unknown signals and bad delays",
		() =>
			Effect.gen(function* () {
				for (const candidate of [
					{ ...schedule, dueAt: "missing" },
					{ ...schedule, occurrence: "missing" },
					{ ...schedule, properties: { entityName: "missing" } },
					{ ...schedule, freshness: { maxAgeHours: 1, confirmedAt: "missing" } },
					{ ...schedule, subject: { ...schedule.subject, entityAlias: "other" } },
					{ ...schedule, signal: "other.signal" },
					{ ...schedule, delayDays: 0 },
				]) {
					yield* Effect.flip(
						Schema.decodeUnknownEffect(PluginManifest)(withSchedules([candidate])),
					);
				}
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)(withSchedules([schedule, schedule])),
				);
			}),
		testTimeout,
	);

	it.effect(
		"rejects schedules for signals delivered to other audiences",
		() =>
			Effect.flip(
				Schema.decodeUnknownEffect(PluginManifest)({
					...withSchedules([schedule]),
					signalSchemas: [
						{
							...manifest.signalSchemas[0],
							audiencePolicy: {
								kind: "related_users",
								subjectSide: "source",
								relationshipSchemaSlug: "test.relationship",
							},
						},
					],
				}),
			),
		testTimeout,
	);
});

describe("operation schemas and hints", () => {
	const operation = {
		auth: "user",
		slug: "write.test",
		demoAccess: "allowed",
		input: { type: "object" },
		output: { type: "string" },
		title: "Fixture operation",
		scriptSlug: "operation.test",
		description: "Write a fixture",
		hints: { idempotent: true, destructive: false },
	};

	it("requires both schema documents and all boolean safety hints", () => {
		for (const invalid of [
			{ ...operation, input: undefined },
			{ ...operation, output: undefined },
			{ ...operation, input: "string" },
			{ ...operation, output: null },
			{ ...operation, hints: undefined },
			{ ...operation, hints: { destructive: false } },
			{ ...operation, hints: { idempotent: "true", destructive: false } },
		]) {
			expect(Schema.decodeUnknownResult(PluginOperation)(invalid)._tag).toBe("Failure");
		}
		expect(Schema.decodeUnknownResult(PluginOperation)(operation)._tag).toBe("Success");
	});
});

const decodeQueries = (queries: Record<string, unknown>, extraScripts: ReadonlyArray<unknown>) =>
	Schema.decodeUnknownResult(PluginManifest)({
		...manifest,
		queries,
		scripts: [...manifest.scripts, ...extraScripts],
	});

describe("declared queries", () => {
	const queryScript = {
		...emptySandboxExecutionMetadata,
		kind: "query",
		name: "Test query",
		slug: "query.test",
		capabilities: ["executeRyotql"],
		entry: "scripts/query.sandbox.ts",
	};
	const scriptQuery = {
		kind: "script",
		title: "Read totals",
		scriptSlug: "query.test",
		description: "Totals by kind",
		result: { totals: { type: "object" } },
		parameters: {
			fields: { kind: { type: "string", description: "Kind", label: { key: "test.kind" } } },
		},
	} as const;

	it("derives script entries that name a query script, which authored manifests cannot declare", () => {
		expect(Result.isSuccess(decodeQueries({ totals: scriptQuery }, [queryScript]))).toBe(true);
		for (const [queries, extraScripts] of [
			[{ totals: scriptQuery }, []],
			[{ totals: { ...scriptQuery, scriptSlug: "operation.test" } }, [queryScript]],
		] as const) {
			expect(Result.isFailure(decodeQueries(queries, extraScripts))).toBe(true);
		}
		expect(
			Result.isFailure(
				Schema.decodeUnknownResult(AuthoredPluginManifest)({
					...authoredManifest,
					queries: { totals: scriptQuery },
				}),
			),
		).toBe(true);
	});

	it("limits query scripts to policy-safe capabilities", () => {
		expect(
			Result.isFailure(
				decodeQueries({}, [{ ...queryScript, capabilities: ["executeRyotql", "httpCall"] }]),
			),
		).toBe(true);
	});

	it("lists the parameter labels of script entries", () => {
		expect(
			manifestTexts({ ...manifest, queries: { totals: scriptQuery } }).find(
				({ path }) => path === "queries.totals.parameters.fields.kind.label",
			)?.text,
		).toEqual({ key: "test.kind" });
	});
});

const rollup = {
	slug: "activity",
	dimensions: [{ name: "kind", type: "string" }],
	measures: [{ name: "amount", type: "number" }],
};

const self = { kind: "self" } as const;

const fold = {
	entityProperties: [],
	scriptSlug: "fold.test",
	events: [{ owner: self, eventSchemaSlug: "changed" }],
	subject: { owner: self, entitySchemaSlug: "entity.test" },
};

const decodeRollups = (rollups: ReadonlyArray<unknown>) =>
	Schema.decodeUnknownResult(PluginFold)({ ...fold, rollups })._tag;

const foldScript = {
	...emptySandboxExecutionMetadata,
	kind: "fold",
	name: "Test fold",
	slug: "fold.test",
	entry: "scripts/fold.sandbox.ts",
} as const;

const decodeFolds = (folds: ReadonlyArray<unknown>, fields: Record<string, unknown> = {}) =>
	Schema.decodeUnknownResult(PluginManifest)({
		...manifest,
		folds,
		scripts: [...manifest.scripts, foldScript],
		...fields,
	})._tag;

describe("manifest folds", () => {
	it("accepts one fold per subject of the plugin's own entity schemas", () => {
		expect(decodeFolds([fold])).toBe("Success");
	});

	it("rejects a second fold of a subject, a missing own subject and a script that is not a fold", () => {
		expect(decodeFolds([fold, fold])).toBe("Failure");
		expect(decodeFolds([{ ...fold, subject: { owner: self, entitySchemaSlug: "missing" } }])).toBe(
			"Failure",
		);
		expect(decodeFolds([{ ...fold, scriptSlug: "operation.test" }])).toBe("Failure");
	});

	it("requires a dependency named by a subject, event or entity property owner to be declared", () => {
		const dependency = { kind: "package", scope: "system", packageId: "ryot/media" } as const;
		const foreign = [
			{ ...fold, subject: { owner: dependency, entitySchemaSlug: "book" } },
			{ ...fold, events: [{ owner: dependency, eventSchemaSlug: "progress" }] },
			{
				...fold,
				entityProperties: [
					{ owner: dependency, entitySchemaSlug: "book", properties: ["publishYear"] },
				],
			},
		];
		for (const declared of foreign) {
			expect(decodeFolds([declared])).toBe("Failure");
			expect(
				decodeFolds([declared], {
					dependencies: { media: { scope: "system", packageId: "ryot/media" } },
				}),
			).toBe("Success");
		}
	});
});

describe("fold rollups", () => {
	it("accepts distinct camelCase names within the slot limits", () => {
		expect(
			decodeRollups([
				{
					...rollup,
					measures: Array.from({ length: 32 }, (_, index) => ({
						type: "count",
						name: `m${index}`,
					})),
				},
				{ ...rollup, slug: "other", dimensions: [] },
			]),
		).toBe("Success");
	});

	it("rejects repeated, reserved or malformed names, missing or excess slots, and repeated slugs", () => {
		for (const rollups of [
			[rollup, rollup],
			[{ ...rollup, measures: [] }],
			[{ ...rollup, measures: [{ name: "kind", type: "count" }] }],
			[{ ...rollup, dimensions: [{ name: "day", type: "string" }] }],
			[{ ...rollup, dimensions: [{ name: "Kind", type: "string" }] }],
			[
				{
					...rollup,
					dimensions: Array.from({ length: 5 }, (_, index) => ({
						type: "entity",
						name: `d${index}`,
					})),
				},
			],
			[
				{
					...rollup,
					measures: Array.from({ length: 33 }, (_, index) => ({
						type: "count",
						name: `m${index}`,
					})),
				},
			],
			["one", "two", "three", "four", "five"].map((slug) => Object.assign({}, rollup, { slug })),
		]) {
			expect(decodeRollups(rollups)).toBe("Failure");
		}
	});
});
