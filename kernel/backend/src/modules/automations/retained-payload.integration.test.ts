import { describe, expect } from "bun:test";

import {
	AutomationRun,
	AutomationTriggerPayload,
} from "@ryot-io/contract/modules/automations/lifecycle";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import {
	AutomationRunId,
	AutomationTriggerId,
	SignalSchemaSlug,
	UserId,
} from "@ryot-io/contract/schema/brands";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { emptySandboxExecutionMetadata, fixtureManifest } from "@ryot-io/contract/testing";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Effect, Layer, Schema } from "effect";

import { insertPluginRevision } from "#modules/plugins/test-support";
import { ScriptRunRepository } from "#modules/scripts/history/repository";
import { DatabaseSession } from "#platform/db/session";
import { automationTrigger } from "#schema/tables/automations";
import { plugin, pluginConfigRevision, sandboxScript } from "#schema/tables/core";
import { scriptRun } from "#schema/tables/script-runs";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { AUTOMATION_HISTORY_PAYLOAD_BYTES, recordQueuedRuns } from "./queued-runs";
import { AutomationTriggerRepository } from "./trigger-repository";

const now = new Date(0);

const seedHistory = Layer.effectDiscard(
	Effect.gen(function* () {
		yield* (yield* DatabaseSession).run((db) =>
			Effect.gen(function* () {
				yield* db
					.insert(automationTrigger)
					.values({
						depth: 0,
						id: "trigger",
						source: "api",
						occurredAt: now,
						operation: "emit",
						category: "signal",
						lane: "interactive",
						resourceKind: "signal",
						executionId: "command",
						initiatorKind: "system",
						rootExecutionId: "command",
						payload: {
							operation: "emit",
							actorUserId: null,
							category: "signal",
							resource: "signal",
							signalSchemaPluginId: null,
							properties: { password: "hidden-without-schema" },
							signalSchemaSlug: SignalSchemaSlug.make("fixture.signal"),
						},
					});
				yield* db
					.insert(sandboxScript)
					.values({
						id: "script",
						name: "Notify",
						contentHash: "hash",
						slug: "kernel.notify",
						source: "private-source",
						compiledCode: "private-code",
						metadata: {
							name: "Notify",
							...emptySandboxExecutionMetadata,
							kind: "automation",
							slug: "kernel.notify",
						},
					});
			}),
		);
	}),
);

const historyDatabaseLayer = Layer.mergeAll(
	ScriptRunRepository.layer,
	AutomationTriggerRepository.layer,
).pipe(
	Layer.provideMerge(seedHistory),
	Layer.provideMerge(isolatedDatabaseLayer("retained_payload_test")),
);

const pinnedRevision = {
	pluginId: "plugin",
	pluginConfigRevisionId: "config",
	pluginRevisionId: "pinned-revision",
};

const seedRun = (
	id: string,
	pin: null | {
		readonly pluginId: string;
		readonly pluginRevisionId: string;
		readonly pluginConfigRevisionId: string;
	} = null,
) =>
	Effect.gen(function* () {
		const trigger = yield* (yield* AutomationTriggerRepository).findById(
			AutomationTriggerId.make("trigger"),
		);
		assert(trigger?.payload);
		yield* recordQueuedRuns(
			[
				yield* Schema.decodeUnknownEffect(AutomationRun)({
					id,
					hookName: id,
					hookSlug: id,
					startedAt: null,
					finishedAt: null,
					skipReason: null,
					status: "queued",
					triggerId: "trigger",
					executionUserId: null,
					sandboxScriptId: "script",
					scriptContentHash: "hash",
					scriptSlug: "kernel.notify",
					queuedAt: now.toISOString(),
					pluginId: pin?.pluginId ?? null,
					targetOwners: [pin?.pluginId ?? null],
					artifactsExpireAt: "2026-09-16T00:00:00.000Z",
					pluginRevisionId: pin?.pluginRevisionId ?? null,
					pluginConfigRevisionId: pin?.pluginConfigRevisionId ?? null,
				}),
			],
			trigger.payload,
		);
	});

const seedPinnedRevisions = (pinnedManifest: (base: PluginManifest) => PluginManifest) =>
	Effect.gen(function* () {
		const base = fixtureManifest();
		const pinned = pinnedManifest(base);
		yield* (yield* DatabaseSession).run((db) =>
			Effect.gen(function* () {
				yield* db
					.insert(plugin)
					.values({ id: "plugin", status: "inactive", packageId: base.metadata.packageId });
				yield* insertPluginRevision(db, {
					manifest: pinned,
					contentHash: "old",
					pluginId: "plugin",
					id: "pinned-revision",
				});
				yield* insertPluginRevision(db, {
					manifest: base,
					pluginId: "plugin",
					contentHash: "current",
					id: "current-revision",
				});
				yield* db
					.update(plugin)
					.set({ activeRevisionId: "current-revision" })
					.where(eq(plugin.id, "plugin"));
				yield* db
					.insert(pluginConfigRevision)
					.values({
						id: "config",
						configuredKeys: [],
						encryptionKeyId: "key",
						nonce: Buffer.alloc(12),
						payloadFingerprint: "fingerprint",
						encryptedPayload: Buffer.alloc(16),
						pluginRevisionId: "pinned-revision",
					});
				yield* db
					.update(sandboxScript)
					.set({ source: null, pluginRevisionId: "pinned-revision" })
					.where(eq(sandboxScript.id, "script"));
			}),
		);
	});

describe("retained automation payloads", () => {
	layer(historyDatabaseLayer)((test) => {
		test.effect(
			"redacts secret entity properties with the pinned revision schema",
			() =>
				Effect.gen(function* () {
					yield* (yield* DatabaseSession).run((db) =>
						Effect.gen(function* () {
							yield* seedPinnedRevisions((base) => ({
								...base,
								entitySchemas: base.entitySchemas.map((entity) =>
									Object.assign({}, entity, {
										propertiesSchema: {
											fields: {
												count: { type: "number", label: "Count", description: "Counter" },
												token: {
													secret: true,
													type: "string",
													label: "Token",
													description: "Secret token",
												},
											},
										} satisfies PropertySchema,
									}),
								),
							}));
							const snapshot = {
								id: "entity",
								name: "Item",
								externalId: null,
								providerId: null,
								populatedAt: null,
								entitySchemaPluginId: "plugin",
								entitySchemaSlug: "fixture-entity",
								createdAt: "2026-09-15T00:00:00.000Z",
								updatedAt: "2026-09-15T00:00:00.000Z",
								properties: { count: 2, token: "hidden" },
							};
							yield* db
								.update(automationTrigger)
								.set({
									category: "change",
									operation: "update",
									resourceKind: "entity",
									payload: yield* Schema.decodeEffect(AutomationTriggerPayload)({
										after: snapshot,
										before: snapshot,
										category: "change",
										resource: "entity",
										operation: "update",
									}),
								})
								.where(eq(automationTrigger.id, "trigger"));
							yield* seedRun("pinned", pinnedRevision);
							const [stored] = yield* db
								.select({ historyPayload: scriptRun.historyPayload })
								.from(scriptRun)
								.where(eq(scriptRun.id, "pinned"));
							expect(stored?.historyPayload).toMatchObject({
								after: { properties: { count: 2 } },
								before: { properties: { count: 2 } },
							});
							expect(stableStringify(stored?.historyPayload)).not.toContain("hidden");
						}),
					);
				}),
			testTimeout,
		);
	});
	layer(historyDatabaseLayer)((test) => {
		test.effect(
			"omits oversized retained payloads and clears history payloads after pruning",
			() =>
				Effect.gen(function* () {
					yield* (yield* DatabaseSession).run((db) =>
						Effect.gen(function* () {
							yield* db
								.update(automationTrigger)
								.set({
									payload: {
										properties: {},
										operation: "emit",
										category: "signal",
										resource: "signal",
										signalSchemaPluginId: null,
										signalSchemaSlug: SignalSchemaSlug.make("fixture.signal"),
										actorUserId: UserId.make("x".repeat(AUTOMATION_HISTORY_PAYLOAD_BYTES)),
									},
								})
								.where(eq(automationTrigger.id, "trigger"));
							yield* seedRun("large");
							const runId = AutomationRunId.make("large");
							const [retained] = yield* db
								.select({
									historyPayload: scriptRun.historyPayload,
									historyPayloadTruncated: scriptRun.historyPayloadTruncated,
								})
								.from(scriptRun)
								.where(eq(scriptRun.id, runId));
							expect(retained).toEqual({ historyPayload: null, historyPayloadTruncated: true });
							yield* db
								.update(automationTrigger)
								.set({ payload: null, payloadPrunedAt: now })
								.where(eq(automationTrigger.id, "trigger"));
							yield* (yield* ScriptRunRepository).clearHistoryPayloads(["trigger"]);
							const [pruned] = yield* db
								.select({
									historyPayload: scriptRun.historyPayload,
									historyPayloadTruncated: scriptRun.historyPayloadTruncated,
								})
								.from(scriptRun)
								.where(eq(scriptRun.id, runId));
							expect(pruned).toEqual({ historyPayload: null, historyPayloadTruncated: false });
						}),
					);
				}),
			testTimeout,
		);
	});
});
