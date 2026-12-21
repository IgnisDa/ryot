import { describe, expect } from "bun:test";

import { DbError } from "@ryot-io/contract/errors";
import type { AutomationTrigger } from "@ryot-io/contract/modules/automations/lifecycle";
import {
	AutomationRun,
	AutomationSignalPayload,
	AutomationTriggerPayload,
} from "@ryot-io/contract/modules/automations/lifecycle";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import type { AuthoredPropertySchema } from "@ryot-io/contract/modules/plugins/manifest-text";
import { AutomationHookSlug, PluginId, UserId } from "@ryot-io/contract/schema/brands";
import { emptySandboxExecutionMetadata, fixtureManifest } from "@ryot-io/contract/testing";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import {
	makeRecordingTracer,
	maxBindParameter,
	recordedStatements,
} from "@ryot-io/testing/recording-tracer";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it, layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { DateTime, Effect, Layer, Schema, type Tracer } from "effect";

import { lifecycleRunId, lifecycleTriggerId } from "#modules/automations/lifecycle/planning";
import { PluginConfigRevisions } from "#modules/plugins/configuration/revisions";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import { ScriptRunRepository } from "#modules/scripts/history/repository";
import { bindParameterLimit, insertChunkSize } from "#platform/db/bind-parameters";
import { DatabaseSession } from "#platform/db/session";
import { user } from "#schema/tables/auth";
import { sandboxScript } from "#schema/tables/core";
import { scriptRun } from "#schema/tables/script-runs";

import { triggerFixture } from "./lifecycle.test-support";
import { recordQueuedRuns, redactAutomationHistoryPayload } from "./queued-runs";
import { AutomationTriggerRepository } from "./trigger-repository";

const encodeJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const fixture = fixtureManifest();
const queueRun = Effect.fn(function* (
	run: AutomationRun,
	triggerPayload: AutomationTriggerPayload,
) {
	const [stored] = yield* recordQueuedRuns([run], triggerPayload);
	assert(stored);
	return stored;
});
const signalManifest: PluginManifest = {
	...fixture,
	signalSchemas: fixture.signalSchemas.map((signal) => ({
		...signal,
		propertiesSchema: {
			fields: {
				public: { type: "string", description: "Public field", label: { key: "test.public" } },
				password: {
					secret: true,
					type: "string",
					description: "Secret field",
					label: { key: "test.password" },
				},
			},
		},
	})),
};

it.effect(
	"redacts secret fields from the retained revision, including nested objects and array items",
	() =>
		Effect.gen(function* () {
			const payload = yield* Schema.decodeEffect(AutomationSignalPayload)({
				operation: "emit",
				category: "signal",
				resource: "signal",
				actorUserId: "owner",
				signalSchemaPluginId: "plugin-1",
				signalSchemaSlug: "fixture.signal",
				properties: { public: "visible", password: "hidden" },
			});
			expect(
				yield* redactAutomationHistoryPayload(
					payload,
					signalManifest,
					payload.signalSchemaPluginId,
				),
			).toEqual<unknown>({ ...payload, properties: { public: "visible" } });
			expect(
				yield* redactAutomationHistoryPayload(payload, null, payload.signalSchemaPluginId),
			).toEqual<unknown>({ ...payload, properties: {} });
			expect(yield* redactAutomationHistoryPayload(payload, signalManifest, null)).toEqual<unknown>(
				{ ...payload, properties: {} },
			);
			expect(payload.properties).toMatchObject({ password: "hidden" });
		}),
	testTimeout,
);

it.effect(
	"redacts mutation snapshots and parent population properties with their own schemas",
	() =>
		Effect.gen(function* () {
			const pinned: PluginManifest = {
				...fixture,
				entitySchemas: fixture.entitySchemas.map((entity) =>
					Object.assign({}, entity, {
						propertiesSchema: {
							fields: {
								count: { type: "number", description: "Counter", label: { key: "test.count" } },
								token: {
									secret: true,
									type: "string",
									description: "Secret token",
									label: { key: "test.token" },
								},
							},
						} satisfies AuthoredPropertySchema,
					}),
				),
			};
			const snapshot = {
				id: "entity",
				name: "Item",
				externalId: null,
				providerId: null,
				populatedAt: null,
				entitySchemaPluginId: null,
				entitySchemaSlug: "fixture-entity",
				createdAt: "2026-09-15T00:00:00.000Z",
				updatedAt: "2026-09-15T00:00:00.000Z",
				properties: { count: 2, token: "hidden" },
			};
			const item = {
				after: snapshot,
				before: snapshot,
				category: "change",
				resource: "entity",
				operation: "update",
			} as const;
			const population = {
				rootPreviouslyPopulated: true,
				scopeEntity: {
					id: "entity",
					name: "Item",
					entitySchemaPluginId: null,
					entitySchemaSlug: "fixture-entity",
				},
				parentEntity: {
					name: "Parent",
					entitySchemaPluginId: null,
					entitySchemaSlug: "fixture-entity",
					properties: { count: 1, token: "hidden" },
				},
			};
			const batch = yield* Schema.decodeEffect(AutomationTriggerPayload)({
				category: "change",
				resource: "entity",
				operation: "batch",
				items: [{ ...item, population }],
			});
			expect(yield* redactAutomationHistoryPayload(batch, pinned, null)).toMatchObject({
				items: [
					{
						after: { properties: { count: 2 } },
						before: { properties: { count: 2 } },
						population: { parentEntity: { properties: { count: 1 } } },
					},
				],
			});
			expect(
				yield* encodeJson(yield* redactAutomationHistoryPayload(batch, pinned, null)),
			).not.toContain("hidden");
		}),
	testTimeout,
);

describe("recordQueuedRuns", () => {
	layer(
		Layer.mergeAll(ScriptRunRepository.layer, AutomationTriggerRepository.layer).pipe(
			Layer.provideMerge(revisionDatabaseLayer),
		),
	)((test) => {
		test.effect(
			"chunks large accepted plans at the parameter boundary and rolls every chunk back on a late replay conflict",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const repo = yield* ScriptRunRepository;
					const triggers = yield* AutomationTriggerRepository;
					const source = revisionPackage();
					const [hook] = source.manifest.hooks;
					assert(hook);
					const hooks = [
						hook,
						...[1, 2, 3].map((index) => Object.assign({}, hook, { slug: `fixture.bulk-${index}` })),
					];
					const installed = yield* installRevisionPackage({
						...source,
						manifest: { ...source.manifest, hooks },
					});
					const config = yield* (yield* PluginConfigRevisions).create({
						properties: {},
						ownerUserId: null,
						scope: "environment",
						pluginInstallationId: null,
						pluginRevisionId: installed.revisionId,
					});
					const recipients = Array.from({ length: 1000 }, (_, index) =>
						UserId.make(`bulk-recipient-${index}`),
					);
					yield* session.run((db) =>
						db
							.insert(user)
							.values(recipients.map((id) => ({ id, name: id, email: `${id}@example.test` }))),
					);
					const scripts = yield* session.run((db) =>
						db
							.select()
							.from(sandboxScript)
							.where(eq(sandboxScript.pluginRevisionId, installed.revisionId)),
					);
					const script = scripts.find(({ slug }) => slug === hook.scriptSlug);
					assert(script);
					const base = yield* Schema.decodeEffect(AutomationRun)({
						id: "bulk-base",
						startedAt: null,
						status: "queued",
						finishedAt: null,
						skipReason: null,
						hookName: hook.name,
						hookSlug: hook.slug,
						executionUserId: null,
						scriptSlug: script.slug,
						sandboxScriptId: script.id,
						pluginId: installed.pluginId,
						triggerId: "bulk-base-trigger",
						pluginConfigRevisionId: config,
						targetOwners: [installed.pluginId],
						queuedAt: "2026-09-15T00:00:00.000Z",
						scriptContentHash: script.contentHash,
						pluginRevisionId: installed.revisionId,
						artifactsExpireAt: "2026-10-15T00:00:00.000Z",
					});
					const runsFor = (trigger: AutomationTrigger, count: number) =>
						hooks
							.flatMap(({ slug, name }) =>
								recipients.map((executionUserId) => {
									const identity = {
										executionUserId,
										triggerId: trigger.id,
										pluginId: base.pluginId,
										hookSlug: AutomationHookSlug.make(slug),
									};
									return Object.assign({}, base, identity, {
										hookName: name,
										id: lifecycleRunId(identity),
									});
								}),
							)
							.slice(0, count)
							.toReversed();
					const boundary = insertChunkSize(scriptRun);
					const boundaryTrigger = yield* triggers.insert(
						triggerFixture("bulk-boundary-plus-one", PluginId.make(installed.pluginId)),
					);
					assert(boundaryTrigger.payload);
					const boundaryRuns = runsFor(boundaryTrigger, boundary + 1);
					const boundarySpans: Tracer.Span[] = [];
					expect(
						yield* session
							.transaction(recordQueuedRuns(boundaryRuns, boundaryTrigger.payload))
							.pipe(Effect.withTracer(makeRecordingTracer(boundarySpans))),
					).toEqual(boundaryRuns);
					const inserts = recordedStatements(boundarySpans).filter((text) =>
						text.startsWith('insert into "script_run"'),
					);
					expect(inserts).toHaveLength(2);
					for (const statement of inserts) {
						expect(maxBindParameter(statement)).toBeLessThanOrEqual(bindParameterLimit);
					}
					const trigger = yield* triggers.insert(
						triggerFixture("bulk-conflict", PluginId.make(installed.pluginId)),
					);
					const triggerPayload = trigger.payload;
					assert(triggerPayload);
					const runs = runsFor(trigger, 4000);
					const first = runs[0];
					const last = runs.at(-1);
					assert(first && last);
					yield* session.transaction(recordQueuedRuns([first, last], triggerPayload));
					const before = yield* repo.listByTrigger(trigger.id);
					const spans: Tracer.Span[] = [];
					const failed = yield* session
						.transaction(
							Effect.gen(function* () {
								yield* session.run((db) =>
									db.update(user).set({ name: "must roll back" }).where(eq(user.id, "owner")),
								);
								return yield* recordQueuedRuns(
									runs.map((run) =>
										run.id === last.id
											? Object.assign({}, run, { hookName: "Conflicting hook" })
											: run,
									),
									triggerPayload,
								);
							}),
						)
						.pipe(Effect.withTracer(makeRecordingTracer(spans)), Effect.exit);
					assertExitFails(
						failed,
						new DbError({ message: `Script run identity conflict: ${last.id}` }),
					);
					const statements = recordedStatements(spans);
					expect(
						statements.filter((text) => text.startsWith('insert into "script_run"')),
					).toHaveLength(Math.ceil(runs.length / boundary));
					expect(yield* repo.listByTrigger(trigger.id)).toEqual(before);
					expect(
						yield* session.run((db) =>
							db.select({ name: user.name }).from(user).where(eq(user.id, "owner")),
						),
					).toEqual([{ name: "Owner" }]);
				}),
			testTimeout,
		);
	});
	layer(
		Layer.mergeAll(ScriptRunRepository.layer, AutomationTriggerRepository.layer).pipe(
			Layer.provideMerge(revisionDatabaseLayer),
		),
	)((test) => {
		test.effect(
			"pins kernel runs and verifies immutable replay after completion",
			() =>
				Effect.gen(function* () {
					const repo = yield* ScriptRunRepository;
					const triggers = yield* AutomationTriggerRepository;
					yield* (yield* DatabaseSession).run((db) =>
						Effect.gen(function* () {
							const trigger = yield* triggers.insert(triggerFixture());
							const payload = trigger.payload;
							assert(payload);
							yield* db
								.insert(sandboxScript)
								.values({
									name: "Notify",
									source: "source",
									id: "kernel-script",
									contentHash: "hash",
									compiledCode: "code",
									slug: "kernel.notify",
									metadata: {
										name: "Notify",
										...emptySandboxExecutionMetadata,
										kind: "automation",
										slug: "kernel.notify",
									},
								});
							const now = DateTime.toDate(DateTime.makeUnsafe(trigger.createdAt));
							const run = yield* Schema.decodeEffect(AutomationRun)({
								id: "run",
								pluginId: null,
								startedAt: null,
								status: "queued",
								finishedAt: null,
								skipReason: null,
								hookName: "Notify",
								targetOwners: [null],
								triggerId: trigger.id,
								executionUserId: null,
								pluginRevisionId: null,
								hookSlug: "kernel.notify",
								scriptContentHash: "hash",
								scriptSlug: "kernel.notify",
								queuedAt: trigger.createdAt,
								pluginConfigRevisionId: null,
								sandboxScriptId: "kernel-script",
								artifactsExpireAt: "2026-10-15T00:00:00.000Z",
							});
							const pinned = { ...run, id: lifecycleRunId(run) };
							expect(yield* queueRun(pinned, payload)).toEqual(pinned);
							expect(yield* repo.listByTrigger(trigger.id)).toMatchObject([pinned]);
							yield* db
								.update(scriptRun)
								.set({ startedAt: now, finishedAt: now, status: "succeeded" })
								.where(eq(scriptRun.id, pinned.id));
							expect(yield* queueRun(pinned, payload)).toMatchObject({ status: "succeeded" });
							expect(
								yield* queueRun({ ...pinned, scriptContentHash: "changed" }, payload).pipe(
									Effect.flip,
								),
							).toMatchObject({ _tag: "DbError" });
							expect(yield* repo.findById(pinned.id)).toMatchObject({ status: "succeeded" });
							const identity = {
								kind: trigger.kind,
								itemIdentity: "item",
								discriminator: "first",
								executionId: trigger.causation.executionId,
							};
							expect(lifecycleTriggerId(identity)).not.toBe(
								lifecycleTriggerId({ ...identity, discriminator: "second" }),
							);
							expect(lifecycleRunId(run)).not.toBe(
								lifecycleRunId({ ...run, pluginId: PluginId.make("kernel") }),
							);
							expect(lifecycleRunId(run)).not.toBe(
								lifecycleRunId({ ...run, executionUserId: UserId.make("system") }),
							);
							expect(
								yield* repo.clearExpiredScriptPins({
									limit: 10,
									now: DateTime.toDate(DateTime.makeUnsafe("2026-10-16T00:00:00.000Z")),
								}),
							).toEqual([{ id: pinned.id }]);
							expect(yield* recordQueuedRuns([pinned], payload)).toEqual([
								{
									...pinned,
									status: "succeeded",
									sandboxScriptId: null,
									startedAt: now.toISOString(),
									finishedAt: now.toISOString(),
								},
							]);
						}),
					);
				}),
			testTimeout,
		);
	});
});
