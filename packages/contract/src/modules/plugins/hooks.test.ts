import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import { PluginPackageId } from "../../schema/brands";
import { DEFAULT_AUTOMATION_RETRY_POLICY } from "../automations/lifecycle";
import { POLICY_SAFE_SANDBOX_CAPABILITIES, SANDBOX_HOST_CAPABILITIES } from "../scripts/wire";
import { PluginManifest } from "./manifest";

const target = {
	resource: "event",
	operation: "create",
	owner: { kind: "self" },
	entitySchemaSlug: "item",
	eventSchemaSlug: "progress",
} as const;
const hook = {
	stage: "before",
	targets: [target],
	slug: "item.policy",
	scriptSlug: "policy",
	name: "Validate progress",
} as const;
const script = {
	slug: "policy",
	kind: "automation",
	runtimeImports: [],
	automationType: "policy",
	name: "Validate progress",
	oauthConnectionFields: [],
	executableDependencies: [],
	requiredPluginConfigKeys: [],
	optionalPluginConfigKeys: [],
	capabilities: ["executeRyotql"],
	entry: "backend/policy.sandbox.ts",
	inputProjection: {
		event: { properties: [] },
		entity: { properties: [] },
		relationship: { properties: [] },
	},
} as const;
const registeredScript = (
	slug: string,
	capabilities: ReadonlyArray<string> = [],
	executableDependencies: ReadonlyArray<{
		readonly slug: string;
		readonly kind: "workflow" | "operation";
	}> = [],
) => ({
	slug,
	name: slug,
	capabilities,
	runtimeImports: [],
	executableDependencies,
	oauthConnectionFields: [],
	kind: "operation" as const,
	requiredPluginConfigKeys: [],
	optionalPluginConfigKeys: [],
	entry: `backend/${slug}.sandbox.ts`,
});
const afterInputProjection = {
	event: { properties: [], compareProperties: [] },
	entity: { properties: [], compareProperties: [], parentEntityProperties: [] },
	relationship: { properties: [], compareProperties: [], parentEntityProperties: [] },
} as const;
const authored = {
	crons: [],
	savedViews: [],
	signalSchemas: [],
	userBootstrap: [],
	httpRateLimits: [],
	configSchema: { fields: {}, unknownKeys: "strict" },
	metadata: {
		icon: "box",
		version: "1",
		name: { key: "test.test" },
		packageId: "test/contract",
		description: { key: "test.test" },
	},
	relationshipSchemas: [
		{
			slug: "contains",
			name: { key: "test.contains" },
			sourceEntitySchemaSlug: "item",
			targetEntitySchemaSlug: "item",
			propertiesSchema: { fields: {} },
		},
	],
	entitySchemas: [
		{
			icon: "box",
			slug: "item",
			name: { key: "test.item" },
			propertiesSchema: { fields: {} },
			eventSchemas: [
				{ slug: "progress", name: { key: "test.progress" }, propertiesSchema: { fields: {} } },
			],
		},
	],
} as const;
const manifest = {
	...authored,
	folds: [],
	hooks: [hook],
	workflows: [],
	providers: [],
	operations: [],
	importSources: [],
	scripts: [script],
	ryotRelease: "11.0.0",
	integrationProviders: [],
};

describe("lifecycle hook declarations", () => {
	it.effect(
		"keeps authored identity independent of target, script, metadata, and ordering",
		() =>
			Effect.gen(function* () {
				const decoded = yield* Schema.decodeEffect(PluginManifest)({
					...manifest,
					hooks: [
						{
							...hook,
							position: 25,
							metadata: { inheritedProperties: ["part"] },
							targets: [
								target,
								{
									resource: "entity",
									operation: "update",
									owner: { kind: "self" },
									entitySchemaSlug: "item",
								},
								{
									operation: "delete",
									owner: { kind: "self" },
									resource: "relationship",
									relationshipSchemaSlug: "contains",
								},
							],
						},
					],
				});
				expect(decoded.hooks[0]).toMatchObject({ position: 25, slug: "item.policy" });
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						hooks: [hook, { ...hook, position: 99, targets: [{ ...target, operation: "delete" }] }],
					}),
				);
			}),
		testTimeout,
	);

	it.effect(
		"validates declared targets",
		() =>
			Effect.gen(function* () {
				expect((yield* Schema.decodeEffect(PluginManifest)(manifest)).hooks).toHaveLength(1);
				for (const targets of [
					[],
					[{ ...target, eventSchemaSlug: "absent" }],
					[{ ...target, entitySchemaSlug: "absent" }],
					[{ ...target, operation: "emit" }],
					[
						{
							resource: "entity",
							operation: "create",
							owner: { kind: "self" },
							entitySchemaSlug: "absent",
						},
					],
					[
						{
							operation: "update",
							owner: { kind: "self" },
							resource: "relationship",
							relationshipSchemaSlug: "absent",
						},
					],
				]) {
					yield* Effect.flip(
						Schema.decodeUnknownEffect(PluginManifest)({
							...manifest,
							hooks: [{ ...hook, targets }],
						}),
					);
				}
			}),
		testTimeout,
	);

	it.effect(
		"allows only policy-safe capabilities before a write",
		() =>
			Effect.gen(function* () {
				for (const capability of SANDBOX_HOST_CAPABILITIES) {
					const candidate = { ...manifest, scripts: [{ ...script, capabilities: [capability] }] };
					if (POLICY_SAFE_SANDBOX_CAPABILITIES.some((safe) => safe === capability)) {
						expect(
							(yield* Schema.decodeUnknownEffect(PluginManifest)(candidate)).scripts[0]
								?.capabilities,
						).toEqual([capability]);
					} else {
						yield* Effect.flip(Schema.decodeUnknownEffect(PluginManifest)(candidate));
					}
				}
			}),
		testTimeout,
	);

	it.effect(
		"resolves plugin-owned collection targets",
		() =>
			Effect.gen(function* () {
				const targets = [
					{
						resource: "entity",
						operation: "update",
						owner: { kind: "self" },
						entitySchemaSlug: "collection",
					},
					{ ...target, eventSchemaSlug: "review", entitySchemaSlug: "collection" },
					{
						operation: "create",
						owner: { kind: "self" },
						resource: "relationship",
						relationshipSchemaSlug: "member-of",
					},
				];
				const collection = {
					icon: "box",
					slug: "collection",
					name: { key: "test.collection" },
					propertiesSchema: { fields: {} },
					eventSchemas: [
						{ slug: "review", name: { key: "test.review" }, propertiesSchema: { fields: {} } },
					],
				};
				const membership = {
					slug: "member-of",
					name: { key: "test.member-of" },
					propertiesSchema: { fields: {} },
					sourceEntitySchemaSlug: "collection",
					targetEntitySchemaSlug: "collection",
				};
				const entitySchemas = [...manifest.entitySchemas, collection];
				const candidate = {
					...manifest,
					entitySchemas,
					hooks: [{ ...hook, targets }],
					relationshipSchemas: [...manifest.relationshipSchemas, membership],
				};
				expect(
					(yield* Schema.decodeUnknownEffect(PluginManifest)(candidate)).entitySchemas,
				).toEqual(entitySchemas);
				for (const invalidTarget of [
					{ ...target, entitySchemaSlug: "absent" },
					{ ...target, eventSchemaSlug: "absent" },
					{ ...target, entitySchemaSlug: "item", eventSchemaSlug: "review" },
					{
						operation: "create",
						owner: { kind: "self" },
						resource: "relationship",
						relationshipSchemaSlug: "absent",
					},
				]) {
					yield* Effect.flip(
						Schema.decodeUnknownEffect(PluginManifest)({
							...candidate,
							hooks: [{ ...hook, targets: [invalidTarget] }],
						}),
					);
				}
			}),
		testTimeout,
	);

	it.effect(
		"lets user after hooks react to kernel data and declared dependencies' data",
		() =>
			Effect.gen(function* () {
				const dependency = {
					scope: "system",
					packageId: PluginPackageId.make("test/library"),
				} as const;
				const after = {
					...manifest,
					dependencies: { library: dependency },
					scripts: [
						{ ...script, automationType: "automation", inputProjection: afterInputProjection },
					],
				};
				const foreign = [
					{
						operation: "update",
						resource: "relationship",
						owner: { kind: "kernel" },
						relationshipSchemaSlug: "member-of",
					},
					{
						resource: "entity",
						operation: "create",
						entitySchemaSlug: "book",
						owner: { kind: "package", ...dependency },
					},
				] as const;
				const accepted = yield* Schema.decodeUnknownEffect(PluginManifest)({
					...after,
					hooks: [{ ...hook, stage: "after", targets: foreign, executionScope: "user" }],
				});
				expect(accepted.hooks[0]?.targets).toEqual(foreign);
				for (const candidate of [
					{
						...after,
						dependencies: undefined,
						hooks: [{ ...hook, stage: "after", targets: foreign, executionScope: "user" }],
					},
					{ ...after, hooks: [{ ...hook, stage: "after", targets: foreign }] },
					{
						...after,
						hooks: [{ ...hook, stage: "after", targets: foreign, executionScope: "global" }],
					},
					{ ...manifest, dependencies: after.dependencies, hooks: [{ ...hook, targets: foreign }] },
					{
						...after,
						hooks: [
							{
								...hook,
								stage: "after",
								executionScope: "user",
								targets: [
									{
										operation: "emit",
										resource: "signal",
										owner: { kind: "kernel" },
										signalSchemaSlug: "integration.disabled",
									},
								],
							},
						],
					},
				]) {
					yield* Effect.flip(Schema.decodeUnknownEffect(PluginManifest)(candidate));
				}
			}),
		testTimeout,
	);

	it.effect(
		"rejects missing, wrong-kind, and wrong-stage script definitions",
		() =>
			Effect.gen(function* () {
				for (const scripts of [
					[],
					[{ ...script, automationType: "automation", inputProjection: afterInputProjection }],
					[{ ...script, automationType: undefined }],
					[{ ...script, kind: "script", automationType: undefined }],
				]) {
					yield* Effect.flip(Schema.decodeUnknownEffect(PluginManifest)({ ...manifest, scripts }));
				}
				yield* Effect.flip(
					Schema.decodeEffect(PluginManifest)({
						...manifest,
						hooks: [{ ...hook, stage: "after" }],
					}),
				);
			}),
		testTimeout,
	);

	it.effect(
		"requires hook resources to be covered by the matching script projection",
		() =>
			Effect.gen(function* () {
				for (const inputProjection of [undefined, {}, { entity: undefined }]) {
					yield* Effect.flip(
						Schema.decodeUnknownEffect(PluginManifest)({
							...manifest,
							scripts: [{ ...script, inputProjection }],
						}),
					);
				}
			}),
		testTimeout,
	);

	it.effect(
		"restricts before-only fields and disallows deferred policy retries",
		() =>
			Effect.gen(function* () {
				for (const addition of [
					{ retry: DEFAULT_AUTOMATION_RETRY_POLICY },
					{ position: 1.5 },
					{ batchMaxItems: 50 },
				]) {
					yield* Effect.flip(
						Schema.decodeEffect(PluginManifest)({ ...manifest, hooks: [{ ...hook, ...addition }] }),
					);
				}
				const after = {
					...manifest,
					hooks: [{ ...hook, stage: "after" }],
					scripts: [
						{ ...script, automationType: "automation", inputProjection: afterInputProjection },
					],
				};
				expect((yield* Schema.decodeUnknownEffect(PluginManifest)(after)).hooks).toHaveLength(1);
				for (const addition of [
					{ position: 1 },
					{ batchFrequency: "item" },
					{ batchFrequency: "once-per-subject" },
					{ batchMaxItems: 50 },
				]) {
					yield* Effect.flip(
						Schema.decodeUnknownEffect(PluginManifest)({
							...after,
							hooks: [{ ...after.hooks[0], ...addition }],
						}),
					);
				}
			}),
		testTimeout,
	);

	it.effect(
		"allows a safe per-hook item cap only on after batch hooks",
		() =>
			Effect.gen(function* () {
				const after = {
					...manifest,
					hooks: [{ ...hook, stage: "after", frequency: "batch" }],
					scripts: [
						{ ...script, automationType: "automation", inputProjection: afterInputProjection },
					],
				};
				for (const batchMaxItems of [1, 50, 1_000]) {
					const decoded = yield* Schema.decodeUnknownEffect(PluginManifest)({
						...after,
						hooks: [{ ...after.hooks[0], batchMaxItems }],
					});
					expect(decoded.hooks[0]).toMatchObject({ batchMaxItems, frequency: "batch" });
				}
				for (const invalidHook of [
					{ ...after.hooks[0], frequency: "item", batchMaxItems: 50 },
					{ ...after.hooks[0], batchMaxItems: 0 },
					{ ...after.hooks[0], batchMaxItems: 1.5 },
					{ ...after.hooks[0], batchMaxItems: 1_001 },
					{ ...after.hooks[0], batchMaxItems: Number.MAX_SAFE_INTEGER + 1 },
				]) {
					yield* Effect.flip(
						Schema.decodeUnknownEffect(PluginManifest)({ ...after, hooks: [invalidHook] }),
					);
				}
			}),
		testTimeout,
	);

	it.effect(
		"permits subject batching only for before-event targets and validates source filters",
		() =>
			Effect.gen(function* () {
				expect(
					(yield* Schema.decodeEffect(PluginManifest)({
						...manifest,
						hooks: [
							{
								...hook,
								batchFrequency: "once-per-subject",
								causationSources: ["api", "provider-refresh"],
							},
						],
					})).hooks,
				).toHaveLength(1);
				for (const change of [
					{
						targets: [
							{
								resource: "entity",
								operation: "create",
								owner: { kind: "self" },
								entitySchemaSlug: "item",
							},
						],
					},
					{ causationSources: [] },
					{ causationSources: ["provider_refresh"] },
				]) {
					yield* Effect.flip(
						Schema.decodeUnknownEffect(PluginManifest)({
							...manifest,
							hooks: [{ ...hook, batchFrequency: "once-per-subject", ...change }],
						}),
					);
				}
			}),
		testTimeout,
	);

	it.effect(
		"restricts batch frequency and execution scope to after hooks with mutation targets",
		() =>
			Effect.gen(function* () {
				const after = {
					...manifest,
					hooks: [{ ...hook, stage: "after" }],
					scripts: [
						{ ...script, automationType: "automation", inputProjection: afterInputProjection },
					],
				};
				for (const addition of [
					{ frequency: "item" },
					{ frequency: "batch" },
					{ executionScope: "user" },
					{ executionScope: "global" },
				]) {
					expect(
						(yield* Schema.decodeUnknownEffect(PluginManifest)({
							...after,
							hooks: [{ ...after.hooks[0], ...addition }],
						})).hooks,
					).toHaveLength(1);
					yield* Effect.flip(
						Schema.decodeEffect(PluginManifest)({ ...manifest, hooks: [{ ...hook, ...addition }] }),
					);
				}
				const nonBatchable = [
					{
						...after,
						scripts: [
							{
								...script,
								capabilities: [],
								automationType: "automation",
								inputProjection: { signal: { properties: [] } },
							},
						],
						hooks: [
							{
								...after.hooks[0],
								targets: [
									{
										operation: "emit",
										resource: "signal",
										owner: { kind: "self" },
										signalSchemaSlug: "changed",
									},
								],
							},
						],
						signalSchemas: [
							{
								slug: "changed",
								catalogState: "active",
								name: { key: "test.changed" },
								propertiesSchema: { fields: {} },
								audiencePolicy: { kind: "actor" },
								notificationHookSlug: "item.policy",
							},
						],
					},
					{
						...after,
						scripts: [
							{
								...script,
								automationType: "automation",
								inputProjection: { providerEntityImport: true },
							},
						],
						hooks: [
							{
								...after.hooks[0],
								targets: [
									{
										operation: "complete",
										owner: { kind: "self" },
										entitySchemaSlug: "item",
										resource: "provider-entity-import",
									},
								],
							},
						],
					},
				];
				for (const candidate of nonBatchable) {
					expect(
						(yield* Schema.decodeUnknownEffect(PluginManifest)({
							...candidate,
							hooks: [{ ...candidate.hooks[0], executionScope: "user" }],
						})).hooks,
					).toHaveLength(1);
					yield* Effect.flip(
						Schema.decodeUnknownEffect(PluginManifest)({
							...candidate,
							hooks: [{ ...candidate.hooks[0], frequency: "batch" }],
						}),
					);
				}
			}),
		testTimeout,
	);

	it.effect(
		"requires external idempotency opt-in for automatic HTTP retries",
		() =>
			Effect.gen(function* () {
				for (const capability of ["httpCall"]) {
					const after = {
						...manifest,
						hooks: [{ ...hook, stage: "after" }],
						scripts: [
							{
								...script,
								capabilities: [capability],
								automationType: "automation",
								inputProjection: afterInputProjection,
							},
						],
					};
					expect((yield* Schema.decodeUnknownEffect(PluginManifest)(after)).hooks).toHaveLength(1);
					yield* Effect.flip(
						Schema.decodeUnknownEffect(PluginManifest)({
							...after,
							hooks: [
								{
									...after.hooks[0],
									retry: { ...DEFAULT_AUTOMATION_RETRY_POLICY, maxAttempts: 3 },
								},
							],
						}),
					);
					expect(
						(yield* Schema.decodeUnknownEffect(PluginManifest)({
							...after,
							hooks: [
								{
									...after.hooks[0],
									retry: {
										...DEFAULT_AUTOMATION_RETRY_POLICY,
										maxAttempts: 3,
										externalIdempotency: "run-id",
									},
								},
							],
						})).hooks,
					).toHaveLength(1);
				}
			}),
		testTimeout,
	);

	it.effect(
		"requires idempotency for external effects in any registered child alternative",
		() =>
			Effect.gen(function* () {
				for (const capability of ["httpCall"] as const) {
					const retry = { ...DEFAULT_AUTOMATION_RETRY_POLICY, maxAttempts: 3 };
					const candidate = {
						...manifest,
						hooks: [{ ...hook, retry, stage: "after" }],
						workflows: [{ slug: "nested", scriptSlug: "nested-workflow" }],
						scripts: [
							{
								...script,
								capabilities: [],
								automationType: "automation",
								inputProjection: afterInputProjection,
								executableDependencies: [
									{
										slug: "delegate",
										kind: "operation",
										selection: { id: "path", key: "delegated", stage: "settings" },
									},
									{
										slug: "safe",
										kind: "operation",
										selection: { id: "path", key: "local", stage: "settings" },
									},
								],
							},
							registeredScript("delegate", [], [{ slug: "nested", kind: "workflow" }]),
							registeredScript("safe"),
							{
								...registeredScript("nested-workflow", [], [{ slug: "effect", kind: "operation" }]),
								kind: "workflow" as const,
							},
							registeredScript("effect", [capability]),
						],
					};
					yield* Effect.flip(Schema.decodeUnknownEffect(PluginManifest)(candidate));
					const decoded = yield* Schema.decodeUnknownEffect(PluginManifest)({
						...candidate,
						hooks: [{ ...candidate.hooks[0], retry: { ...retry, externalIdempotency: "run-id" } }],
					});
					expect(decoded.scripts.find(({ slug }) => slug === "policy")?.capabilities).toEqual([]);
				}
			}),
		testTimeout,
	);

	it.effect(
		"rejects unresolved delegated script and workflow targets",
		() =>
			Effect.gen(function* () {
				for (const dependency of [
					{ kind: "operation", slug: "missing-script" },
					{ kind: "workflow", slug: "missing-workflow" },
				]) {
					yield* Effect.flip(
						Schema.decodeUnknownEffect(PluginManifest)({
							...manifest,
							scripts: [
								{
									...script,
									automationType: "automation",
									executableDependencies: [dependency],
									inputProjection: afterInputProjection,
								},
							],
							hooks: [
								{
									...hook,
									stage: "after",
									retry: {
										...DEFAULT_AUTOMATION_RETRY_POLICY,
										maxAttempts: 3,
										externalIdempotency: "run-id",
									},
								},
							],
						}),
					);
				}
			}),
		testTimeout,
	);

	it.effect(
		"binds signal notifications to an after hook targeting that signal",
		() =>
			Effect.gen(function* () {
				const signal = {
					slug: "changed",
					catalogState: "active",
					name: { key: "test.changed" },
					propertiesSchema: { fields: {} },
					audiencePolicy: { kind: "actor" },
					notificationHookSlug: "item.notify",
				};
				const notification = {
					...hook,
					stage: "after",
					slug: "item.notify",
					targets: [
						{
							operation: "emit",
							resource: "signal",
							owner: { kind: "self" },
							signalSchemaSlug: "changed",
						},
					],
				};
				const candidate = {
					...manifest,
					hooks: [notification],
					signalSchemas: [signal],
					scripts: [
						{
							...script,
							capabilities: [],
							automationType: "automation",
							inputProjection: { signal: { properties: [] } },
						},
					],
				};
				expect(
					(yield* Schema.decodeUnknownEffect(PluginManifest)(candidate)).signalSchemas[0]
						?.notificationHookSlug,
				).toBe("item.notify");
				for (const change of [
					{ hooks: [{ ...notification, targets: [target] }] },
					{ hooks: [{ ...notification, stage: "before" }] },
					{ signalSchemas: [{ ...signal, notificationHookSlug: "policy" }] },
				]) {
					yield* Effect.flip(
						Schema.decodeUnknownEffect(PluginManifest)({ ...candidate, ...change }),
					);
				}
			}),
		testTimeout,
	);

	it.effect(
		"accepts provider completion only as an after fact for a declared entity schema",
		() =>
			Effect.gen(function* () {
				const after = {
					...manifest,
					scripts: [
						{
							...script,
							automationType: "automation",
							inputProjection: { providerEntityImport: true },
						},
					],
					hooks: [
						{
							...hook,
							stage: "after",
							targets: [
								{
									operation: "complete",
									owner: { kind: "self" },
									entitySchemaSlug: "item",
									resource: "provider-entity-import",
								},
							],
						},
					],
				};
				expect((yield* Schema.decodeUnknownEffect(PluginManifest)(after)).hooks).toHaveLength(1);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(PluginManifest)({
						...after,
						hooks: [{ ...hook, targets: after.hooks[0]?.targets }],
					}),
				);
			}),
		testTimeout,
	);
});
