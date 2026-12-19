import { expect } from "bun:test";

import { DbError } from "@ryot-io/contract/errors";
import type { PluginCron, PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import {
	PluginId,
	PluginPackageId,
	SandboxScriptId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import {
	emptySandboxExecutionMetadata,
	fixtureManifest,
	testPluginPackageId,
} from "@ryot-io/contract/testing";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { it, layer } from "@voila.dev/effect-bun-test";
import { Context, Deferred, Effect, Fiber, Layer, Ref } from "effect";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { mutationAdmissionTestLayer } from "#modules/mutations/admission.test-support";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import type { PluginRevision, StoredPluginIdentity } from "#modules/plugins/packages/types";
import { makeAppConfigLayer, makeWorkflowEngine } from "#testing/effect";

import {
	pluginCronExecutionId,
	PluginCronService,
	privatePluginCronExecutionId,
} from "./plugin-cron";

type Catalog = Readonly<Record<string, PluginRegistryEntry>>;

type PluginRegistryEntry = PluginRevision & StoredPluginIdentity;

type CapturedRun = Parameters<WorkflowEngine["Service"]["execute"]>[1];

type ResolveActivePluginCron = PluginRuntimeResolver["Service"]["resolveActivePluginCron"];

class DispatchedRuns extends Context.Service<
	DispatchedRuns,
	Effect.Effect<ReadonlyArray<CapturedRun>>
>()("@ryot-io/kernel-backend/modules/scheduler/plugin-cron.test/DispatchedRuns") {}

class PluginCatalog extends Context.Service<
	PluginCatalog,
	{ readonly load: (plugin: PluginRegistryEntry) => Effect.Effect<void> }
>()("@ryot-io/kernel-backend/modules/scheduler/plugin-cron.test/PluginCatalog") {}

const recordingWorkflowEngineLayer = (failingExecutionId?: string) =>
	Layer.effectContext(
		Effect.gen(function* () {
			const dispatched = yield* Ref.make<ReadonlyArray<CapturedRun>>([]);
			return Context.make(
				WorkflowEngine,
				makeWorkflowEngine({
					execute: (_workflow, options) =>
						options.executionId === failingExecutionId
							? Effect.fail("dispatch failed")
							: Ref.update(dispatched, (all) => [...all, options]).pipe(
									Effect.as(options.executionId),
								),
				}),
			).pipe(Context.add(DispatchedRuns, Ref.get(dispatched)));
		}),
	);

const testDate = new Date(0);

const normalizedPlugin = (
	pluginSlug: string,
	schedule: PluginCron["schedule"] = { cron: "* * * * *" },
): PluginRegistryEntry => {
	const manifest = fixtureManifest(testPluginPackageId());
	const declared = manifest.scripts[0];
	assert(declared);
	const scriptSlug = `${pluginSlug}-script`;
	const script = { ...declared, slug: scriptSlug };
	const normalizedManifest = {
		...manifest,
		hooks: [],
		savedViews: [],
		scripts: [script],
		entitySchemas: [],
		signalSchemas: [],
		relationshipSchemas: [],
		metadata: { ...manifest.metadata },
		crons: [
			{ schedule, scriptSlug, slug: `${pluginSlug}-cron`, description: `${pluginSlug} cron` },
		],
	} satisfies PluginManifest;
	const { entry, ...metadata } = script;
	return {
		ownerId: null,
		id: `${pluginSlug}-id`,
		scope: "system" as const,
		manifest: normalizedManifest,
		contentHash: `${pluginSlug}-source`,
		packageId: manifest.metadata.packageId,
		activationId: `${pluginSlug}-activation`,
		scripts: [
			{
				entry,
				metadata,
				slug: scriptSlug,
				name: declared.name,
				contentHash: `${pluginSlug}-compiled`,
			},
		],
	};
};

const normalizedWorkflowPlugin = (pluginSlug: string): PluginRegistryEntry => {
	const plugin = normalizedPlugin(pluginSlug);
	const script = plugin.manifest.scripts[0];
	const compiled = plugin.scripts[0];
	assert(script);
	assert(compiled);
	const workflowSlug = `${pluginSlug}-workflow`;
	const workflowScript = { ...script, kind: "workflow" as const, capabilities: [] as const };
	return {
		...plugin,
		scripts: [{ ...compiled, metadata: workflowScript }],
		manifest: {
			...plugin.manifest,
			scripts: [workflowScript],
			workflows: [{ slug: workflowSlug, scriptSlug: workflowScript.slug }],
			crons: [
				{
					slug: `${pluginSlug}-cron`,
					schedule: { cron: "* * * * *" },
					scriptSlug: workflowScript.slug,
					description: `${pluginSlug} cron`,
				},
			],
		},
	};
};

const resolveFromCatalog =
	(plugins: Effect.Effect<Catalog>): ResolveActivePluginCron =>
	({ cronSlug, pluginId }) =>
		Effect.map(plugins, (current) => {
			const plugin = current[pluginId];
			const cron = plugin?.manifest.crons.find(({ slug }) => slug === cronSlug);
			if (!cron) {
				return null;
			}
			const slug = cron.scriptSlug;
			const kind =
				plugin?.manifest.scripts.find((script) => script.slug === slug)?.kind ?? "automation";
			return {
				cron,
				script: {
					slug,
					pluginId,
					name: slug,
					source: "source",
					providerId: null,
					compiledFormat: 1,
					createdAt: new Date(0),
					compiledCode: "compiled",
					contentHash: `${slug}-hash`,
					id: SandboxScriptId.make(`${slug}-id`),
					pluginRevisionId: `${pluginId}-revision-id`,
					metadata: {
						kind,
						slug,
						name: slug,
						capabilities: [],
						runtimeImports: [],
						requiredPluginConfigKeys: [],
					},
				},
			};
		});

const makeLayer = (
	options: {
		failingExecutionId?: string;
		infrequentCronJobsSchedule?: string;
		plugins?: ReadonlyArray<PluginRegistryEntry>;
		resolveActivePluginCron?: (plugins: Effect.Effect<Catalog>) => ResolveActivePluginCron;
		listPrivateCronSchedules?: PluginRuntimeResolver["Service"]["listPrivateCronSchedules"];
	} = {},
) =>
	Layer.unwrap(
		Effect.gen(function* () {
			const catalog = yield* Ref.make<Catalog>(
				Object.fromEntries((options.plugins ?? []).map((plugin) => [plugin.id, plugin])),
			);
			const plugins = Ref.get(catalog);
			return PluginCronService.layer.pipe(
				Layer.provideMerge(
					Layer.mergeAll(
						makeAppConfigLayer({
							scheduler: {
								infrequentCronJobsSchedule: options.infrequentCronJobsSchedule ?? "0 0 * * *",
							},
						}),
						mutationAdmissionTestLayer,
						Layer.mock(PluginRuntimeResolver)({
							listPrivateCronSchedules:
								options.listPrivateCronSchedules ?? (() => Effect.succeed([])),
							resolveActivePluginCron: (options.resolveActivePluginCron ?? resolveFromCatalog)(
								plugins,
							),
							listSystemCronSchedules: () =>
								Effect.map(plugins, (current) =>
									Object.values(current)
										.flatMap((plugin) =>
											plugin.manifest.crons.map((cron) => ({
												cron,
												pluginId: plugin.id,
												packageId: plugin.packageId,
											})),
										)
										.sort(
											(left, right) =>
												compareCodeUnits(left.packageId, right.packageId) ||
												compareCodeUnits(left.cron.slug, right.cron.slug),
										),
								),
						}),
						recordingWorkflowEngineLayer(options.failingExecutionId),
						Layer.succeed(PluginCatalog, {
							load: (plugin) =>
								Ref.update(catalog, (current) => ({ ...current, [plugin.id]: plugin })),
						}),
					),
				),
			);
		}),
	);

class SelectionGate extends Context.Service<
	SelectionGate,
	{ readonly release: Deferred.Deferred<void>; readonly selected: Deferred.Deferred<void> }
>()("@ryot-io/kernel-backend/modules/scheduler/plugin-cron.test/SelectionGate") {}

const gatedSelectionLayer = (plugins: ReadonlyArray<PluginRegistryEntry>) =>
	Layer.unwrap(
		Effect.gen(function* () {
			const selected = yield* Deferred.make<void>();
			const release = yield* Deferred.make<void>();
			return Layer.merge(
				makeLayer({
					plugins,
					resolveActivePluginCron: (catalog) => (identity) =>
						Effect.gen(function* () {
							const plugin = (yield* catalog)[identity.pluginId];
							const cron = plugin?.manifest.crons.find(({ slug }) => slug === identity.cronSlug);
							assert(plugin);
							assert(cron);
							const script = plugin.scripts.find(({ slug }) => slug === cron.scriptSlug);
							assert(script);
							yield* Deferred.succeed(selected, undefined);
							yield* Deferred.await(release);
							return {
								cron,
								script: {
									...script,
									providerId: null,
									createdAt: testDate,
									pluginId: identity.pluginId,
									id: SandboxScriptId.make(`${script.contentHash}-id`),
									pluginRevisionId: `${identity.pluginId}-revision-id`,
								},
							};
						}),
				}),
				Layer.succeed(SelectionGate, { release, selected }),
			);
		}),
	);

layer(makeLayer({ plugins: [normalizedPlugin("fixture")] }))((test) => {
	test.effect(
		"dispatches due plugin crons as deterministic system sandbox runs",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginCronService;
				yield* service.dispatchDue(60_000);
				expect(yield* yield* DispatchedRuns).toEqual([
					{
						executionId: "plugin-cron-10-fixture-id-12-fixture-cron-60000",
						payload: {
							input: {},
							lane: "background",
							resolutionMode: "exact",
							subject: { type: "system" },
							scriptId: SandboxScriptId.make("fixture-script-id"),
							executionId: "plugin-cron-10-fixture-id-12-fixture-cron-60000",
						},
					},
				]);
			}),
		testTimeout,
	);
});

layer(
	makeLayer({
		plugins: [
			{ ...normalizedPlugin("whiskey"), id: "first-id" },
			{ ...normalizedPlugin("whiskey"), id: "second-id" },
		],
	}),
)((test) => {
	test.effect(
		"gives same-name system schedules independent local-owner execution ids",
		() =>
			Effect.gen(function* () {
				yield* (yield* PluginCronService).dispatchDue(60_000);
				expect((yield* yield* DispatchedRuns).map(({ executionId }) => executionId).sort()).toEqual(
					[
						pluginCronExecutionId("first-id", "whiskey-cron", 60_000),
						pluginCronExecutionId("second-id", "whiskey-cron", 60_000),
					].sort(),
				);
			}),
		testTimeout,
	);
});

layer(
	makeLayer({
		infrequentCronJobsSchedule: "* * * * *",
		plugins: [normalizedPlugin("fixture", { tier: "infrequent" })],
	}),
)((test) => {
	test.effect(
		"resolves infrequent plugin cron schedules from application config",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginCronService;
				yield* service.dispatchDue(60_000);
				expect(yield* yield* DispatchedRuns).toHaveLength(1);
			}),
		testTimeout,
	);
});

const midnight = Date.UTC(2026, 0, 2);

layer(makeLayer({ plugins: [normalizedPlugin("fixture", { tier: "infrequent" })] }))((test) => {
	test.effect(
		"runs the latest slot missed before boot under the execution id its tick uses",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginCronService;
				yield* service.dispatchMissed(midnight + 6 * 60 * 60_000, () =>
					Effect.succeed(new Set<string>()),
				);
				yield* service.dispatchDue(midnight);
				expect((yield* yield* DispatchedRuns).map(({ executionId }) => executionId)).toEqual([
					pluginCronExecutionId("fixture-id", "fixture-cron", midnight),
					pluginCronExecutionId("fixture-id", "fixture-cron", midnight),
				]);
			}),
		testTimeout,
	);
});

layer(
	makeLayer({
		plugins: [
			normalizedPlugin("failed"),
			normalizedPlugin("succeeded"),
			normalizedPlugin("missing"),
		],
	}),
)((test) => {
	test.effect(
		"skips settled cron slots at startup while dispatching missing work",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginCronService;
				const slot = (name: string) =>
					pluginCronExecutionId(`${name}-id`, `${name}-cron`, midnight);
				yield* service.dispatchMissed(midnight + 1, (workflow, ids) => {
					expect(workflow).toBe("ScriptExecutionWorkflow");
					expect(new Set(ids)).toEqual(
						new Set([slot("failed"), slot("missing"), slot("succeeded")]),
					);
					return Effect.succeed(new Set([slot("failed"), slot("succeeded")]));
				});
				expect((yield* yield* DispatchedRuns).map(({ executionId }) => executionId)).toEqual([
					slot("missing"),
				]);
			}),
		testTimeout,
	);
});

layer(
	makeLayer({
		infrequentCronJobsSchedule: "not a cron",
		plugins: [normalizedPlugin("fixture", { tier: "infrequent" })],
	}),
)((test) => {
	test.effect(
		"skips infrequent plugin crons when the configured schedule is invalid",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginCronService;
				yield* service.dispatchDue(60_000);
				expect(yield* yield* DispatchedRuns).toEqual([]);
			}),
		testTimeout,
	);
});

const privateDiscoveryError = new DbError({ message: "private cron discovery failed" });

layer(
	makeLayer({
		plugins: [normalizedPlugin("fixture")],
		listPrivateCronSchedules: () => Effect.fail(privateDiscoveryError),
	}),
)((test) => {
	test.effect(
		"fails the tick when private cron discovery fails",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginCronService;
				const exit = yield* Effect.exit(service.dispatchDue(60_000));
				assertExitFails(exit, privateDiscoveryError);
				expect(yield* yield* DispatchedRuns).toEqual([]);
			}),
		testTimeout,
	);
});

layer(makeLayer({ plugins: [normalizedPlugin("first"), normalizedPlugin("second")] }))((test) => {
	test.effect(
		"targets exactly one script cron",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginCronService;
				expect(
					yield* service.trigger(PluginId.make("second-id"), "second-cron", "parent-id"),
				).toEqual<unknown>({
					status: "executed",
					pluginId: "second-id",
					cronSlug: "second-cron",
					result: "plugin-cron-9-second-id-11-second-cron-parent-id",
					executionId: "plugin-cron-9-second-id-11-second-cron-parent-id",
				});
				const captured = yield* yield* DispatchedRuns;
				expect(captured).toHaveLength(1);
				expect(captured[0]?.payload).toMatchObject({
					subject: { type: "system" },
					scriptId: SandboxScriptId.make("second-script-id"),
				});
			}),
		testTimeout,
	);
});

layer(makeLayer({ plugins: [normalizedWorkflowPlugin("fixture")] }))((test) => {
	test.effect(
		"targets one workflow cron through the durable workflow shell",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginCronService;
				const result = yield* service.trigger(
					PluginId.make("fixture-id"),
					"fixture-cron",
					"parent-id",
				);
				expect(result).toMatchObject({
					status: "executed",
					pluginId: "fixture-id",
					cronSlug: "fixture-cron",
					executionId: "plugin-cron-10-fixture-id-12-fixture-cron-parent-id",
				});
				const captured = yield* yield* DispatchedRuns;
				expect(captured).toHaveLength(1);
				expect(captured[0]?.payload).toMatchObject({
					input: {},
					resolutionMode: "exact",
					subject: { type: "system" },
					scriptId: SandboxScriptId.make("fixture-script-id"),
				});
			}),
		testTimeout,
	);
});

layer(makeLayer({ plugins: [normalizedPlugin("fixture")] }))((test) => {
	test.effect(
		"returns notFound without dispatching an unknown cron",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginCronService;
				expect(
					yield* service.trigger(PluginId.make("fixture-id"), "unknown", "parent-id"),
				).toEqual<unknown>({ status: "notFound", cronSlug: "unknown", pluginId: "fixture-id" });
				expect(yield* yield* DispatchedRuns).toEqual([]);
			}),
		testTimeout,
	);
});

layer(
	makeLayer({
		plugins: [normalizedPlugin("fixture")],
		failingExecutionId: "plugin-cron-10-fixture-id-12-fixture-cron-parent-id",
	}),
)((test) => {
	test.effect(
		"reports workflow failures from manual cron triggers",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginCronService;
				const result = yield* service.trigger(
					PluginId.make("fixture-id"),
					"fixture-cron",
					"parent-id",
				);
				expect(result).toMatchObject({
					status: "failed",
					pluginId: "fixture-id",
					cronSlug: "fixture-cron",
					result: { error: { phase: "execute", message: "dispatch failed" } },
				});
				expect(yield* yield* DispatchedRuns).toEqual([]);
			}),
		testTimeout,
	);
});

layer(makeLayer())((test) => {
	test.effect(
		"observes hot-loaded snapshots without scheduler registration",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginCronService;
				yield* service.dispatchDue(60_000);
				yield* (yield* PluginCatalog).load(normalizedPlugin("hot"));
				yield* service.dispatchDue(120_000);
				expect((yield* yield* DispatchedRuns).map(({ executionId }) => executionId)).toEqual([
					"plugin-cron-6-hot-id-8-hot-cron-120000",
				]);
			}),
		testTimeout,
	);
});

layer(gatedSelectionLayer([normalizedPlugin("fixture")]))((test) => {
	test.effect(
		"dispatches a manifest entry and script selected from one snapshot during replacement",
		() =>
			Effect.gen(function* () {
				const replacement = normalizedPlugin("fixture");
				const replacementScript = replacement.scripts[0];
				assert(replacementScript);
				const { release, selected } = yield* SelectionGate;
				const service = yield* PluginCronService;
				const fiber = yield* Effect.forkChild(service.dispatchDue(60_000));
				yield* Deferred.await(selected);
				yield* (yield* PluginCatalog).load({
					...replacement,
					scripts: [{ ...replacementScript, contentHash: "new-compiled" }],
				});
				yield* Deferred.succeed(release, undefined);
				yield* Fiber.join(fiber);
				expect((yield* yield* DispatchedRuns)[0]?.payload).toMatchObject({
					scriptId: SandboxScriptId.make("fixture-compiled-id"),
				});
			}),
		testTimeout,
	);
});

layer(
	makeLayer({
		plugins: [normalizedPlugin("missing"), normalizedPlugin("working")],
		failingExecutionId: "plugin-cron-10-missing-id-12-missing-cron-60000",
	}),
)((test) => {
	test.effect(
		"isolates unavailable and failed cron dispatches",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginCronService;
				yield* service.dispatchDue(60_000);
				expect((yield* yield* DispatchedRuns).map(({ executionId }) => executionId)).toEqual([
					"plugin-cron-10-working-id-12-working-cron-60000",
				]);
			}),
		testTimeout,
	);
});

it("builds stable execution ids", () => {
	expect(pluginCronExecutionId("example", "trending", 60_000)).toBe(
		"plugin-cron-7-example-8-trending-60000",
	);
	expect(pluginCronExecutionId("a", "b-c", 60_000)).not.toBe(
		pluginCronExecutionId("a-b", "c", 60_000),
	);
});

const privateCronSchedule = (installationId: string, userId: string) => ({
	installationId,
	userId: UserId.make(userId),
	pluginId: "private-plugin-id",
	packageId: PluginPackageId.make("test/private"),
	cron: {
		slug: "private-cron",
		description: "Private cron",
		scriptSlug: "private-script",
		schedule: { cron: "* * * * *" },
	} satisfies PluginCron,
});

const privateCronScriptRow = (installationId: string) => ({
	providerId: null,
	source: "source",
	compiledFormat: 1,
	createdAt: testDate,
	name: "Private script",
	slug: "private-script",
	compiledCode: "compiled",
	pluginId: "private-plugin-id",
	contentHash: "private-script-hash",
	pluginRevisionId: "private-revision-id",
	id: SandboxScriptId.make(`${installationId}-script-id`),
	metadata: {
		...emptySandboxExecutionMetadata,
		name: "Private script",
		slug: "private-script",
		kind: "automation" as const,
	},
});

const makePrivateCronLayer = (
	schedules: ReadonlyArray<ReturnType<typeof privateCronSchedule>>,
	dispatchable: ReadonlyArray<string> = schedules.map(({ installationId }) => installationId),
) =>
	PluginCronService.layer.pipe(
		Layer.provideMerge(
			Layer.mergeAll(
				mutationAdmissionTestLayer,
				makeAppConfigLayer({ scheduler: { infrequentCronJobsSchedule: "0 0 * * *" } }),
				Layer.mock(PluginRuntimeResolver)({
					listSystemCronSchedules: () => Effect.succeed([]),
					listPrivateCronSchedules: () => Effect.succeed([...schedules]),
					resolvePrivatePluginCron: ({ cronSlug, installationId }) => {
						const schedule = schedules.find(
							(candidate) =>
								candidate.cron.slug === cronSlug && candidate.installationId === installationId,
						);
						return Effect.succeed(
							schedule && dispatchable.includes(installationId)
								? {
										cron: schedule.cron,
										userId: schedule.userId,
										packageId: schedule.packageId,
										script: privateCronScriptRow(installationId),
									}
								: null,
						);
					},
				}),
				recordingWorkflowEngineLayer(),
			),
		),
	);

layer(
	makePrivateCronLayer([
		privateCronSchedule("installation-1", "user-1"),
		privateCronSchedule("installation-2", "user-2"),
	]),
)((test) => {
	test.effect(
		"dispatches one private cron per installation with its owner subject",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginCronService;
				yield* service.dispatchDue(60_000);
				expect(yield* yield* DispatchedRuns).toEqual([
					{
						executionId: "private-plugin-cron-14-installation-1-12-private-cron-60000",
						payload: {
							input: {},
							lane: "background",
							resolutionMode: "exact",
							subject: { type: "user", userId: "user-1" },
							scriptId: SandboxScriptId.make("installation-1-script-id"),
							executionId: "private-plugin-cron-14-installation-1-12-private-cron-60000",
						},
					},
					{
						executionId: "private-plugin-cron-14-installation-2-12-private-cron-60000",
						payload: {
							input: {},
							lane: "background",
							resolutionMode: "exact",
							subject: { type: "user", userId: "user-2" },
							scriptId: SandboxScriptId.make("installation-2-script-id"),
							executionId: "private-plugin-cron-14-installation-2-12-private-cron-60000",
						},
					},
				]);
			}),
		testTimeout,
	);
});

layer(makePrivateCronLayer([privateCronSchedule("installation-1", "user-1")], []))((test) => {
	test.effect(
		"does not dispatch a private cron whose installation stopped being available",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginCronService;
				yield* service.dispatchDue(60_000);
				expect(yield* yield* DispatchedRuns).toEqual([]);
			}),
		testTimeout,
	);
});

it("separates private and system cron execution id spaces", () => {
	expect(privatePluginCronExecutionId("install-1", "trending", 60_000)).toBe(
		"private-plugin-cron-9-install-1-8-trending-60000",
	);
	expect(privatePluginCronExecutionId("a", "b-c", 60_000)).not.toBe(
		privatePluginCronExecutionId("a-b", "c", 60_000),
	);
	expect(privatePluginCronExecutionId("example", "trending", 60_000)).not.toBe(
		pluginCronExecutionId("example", "trending", 60_000),
	);
});
