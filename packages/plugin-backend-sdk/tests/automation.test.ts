import { describe, expect, test } from "bun:test";

import {
	automationInputSchema,
	automationPolicyBatchInputSchema,
	automationPolicyBatchResultSchema,
	automationPolicyInputSchema,
	defineAutomation,
	defineAutomationPolicy,
	signalNotification,
	SignalNotificationError,
} from "@ryot-io/plugin-backend-sdk/automation";
import { signalAutomationInput } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import { changesOutputSchema, sandboxManifestSchema } from "../src/core";
import { SANDBOX_SCRIPT_DEFINITION } from "../src/driver";

const manifest = {
	kind: "automation",
	name: "Test automation",
	slug: "test-automation",
	automationType: "automation",
	inputProjection: {
		event: {
			properties: ["progress"],
			compareProperties: [{ equality: "json", property: "progress" }],
		},
	},
} as const;
const run = () => Effect.succeed({});
const progressTarget = {
	resource: "event",
	operation: "create",
	owner: { kind: "self" },
	entitySchemaSlug: "item",
	eventSchemaSlug: "progress",
} as const;
const policyRun = () => Effect.succeed({ items: [] });

describe("automation definitions", () => {
	it.effect(
		"rejects authored capabilities on policy manifests at the SDK boundary",
		() =>
			Effect.gen(function* () {
				for (const capability of [
					"log",
					"httpCall",
					"setCachedValue",
					"claimPersistentValue",
					"scratch",
				]) {
					yield* Effect.flip(
						Schema.decodeUnknownEffect(sandboxManifestSchema)({
							...manifest,
							automationType: "policy",
							capabilities: [capability],
							inputProjection: { event: { properties: ["progress"] } },
						}),
					);
				}
			}),
		testTimeout,
	);

	it.effect(
		"separates request policies from committed-change invocations",
		() =>
			Effect.gen(function* () {
				const context = {
					hookSlug: "test.policy",
					executionUserId: "user-1",
					occurredAt: "2026-09-15T00:00:00.000Z",
					causation: {
						depth: 0,
						source: "api",
						parentRunId: null,
						lane: "interactive",
						parentTriggerId: null,
						executionId: "command-1",
						rootExecutionId: "command-1",
						initiator: { kind: "user", id: "user-1" },
					},
				};
				const request = {
					...context,
					payload: {
						resource: "event",
						category: "request",
						operation: "create",
						draft: {
							properties: {},
							entityId: "entity-1",
							sessionEntityId: null,
							entitySchemaSlug: "item",
							eventSchemaPluginId: null,
							entitySchemaPluginId: null,
							eventSchemaSlug: "progress",
							occurredAt: context.occurredAt,
						},
					},
				};
				expect(
					(yield* Schema.decodeUnknownEffect(automationPolicyInputSchema)({ automation: request }))
						.automation.payload,
				).toMatchObject({ category: "request" });
				yield* Effect.flip(
					Schema.decodeUnknownEffect(automationInputSchema)({
						automation: { ...request, runId: "run-1", triggerId: "trigger-1" },
					}),
				);
				yield* Effect.flip(
					Schema.decodeUnknownEffect(automationPolicyInputSchema)({
						automation: {
							...context,
							payload: {
								properties: {},
								operation: "emit",
								actorUserId: null,
								category: "signal",
								resource: "signal",
								signalSchemaPluginId: null,
								signalSchemaSlug: "changed",
							},
						},
					}),
				);
			}),
		testTimeout,
	);

	test("carries the trigger and its input projection into the manifest", () => {
		const trigger = { targets: [progressTarget], inputProjection: manifest.inputProjection };
		const automation = defineAutomation({
			run,
			trigger,
			slug: manifest.slug,
			name: manifest.name,
			retry: {
				maxAttempts: 1,
				maxDelayMs: 1000,
				initialDelayMs: 1000,
				externalIdempotency: "none",
			},
		});
		const policyManifest = {
			...manifest,
			automationType: "policy",
			inputProjection: { event: { properties: ["progress"] } },
		} as const;
		const policyTrigger = {
			position: 10,
			targets: [progressTarget],
			inputProjection: policyManifest.inputProjection,
		};
		const policy = defineAutomationPolicy({
			run: policyRun,
			trigger: policyTrigger,
			slug: policyManifest.slug,
			name: policyManifest.name,
		});

		expect(automation).toMatchObject({
			run,
			trigger,
			manifest,
			retry: { maxAttempts: 1 },
			output: changesOutputSchema,
			input: automationInputSchema,
			definitionType: SANDBOX_SCRIPT_DEFINITION,
		});
		expect(policy).toMatchObject({
			run: policyRun,
			trigger: policyTrigger,
			manifest: policyManifest,
			input: automationPolicyBatchInputSchema,
			output: automationPolicyBatchResultSchema,
			definitionType: SANDBOX_SCRIPT_DEFINITION,
		});
	});

	it.effect(
		"delivers the immutable signal and causation without an execution query",
		() =>
			Effect.gen(function* () {
				const input = yield* Schema.decodeEffect(automationInputSchema)({
					automation: {
						runId: "run-1",
						executionUserId: null,
						triggerId: "trigger-1",
						hookSlug: "test.notify",
						hookMetadata: { title: "Updated" },
						occurredAt: "2026-07-29T00:00:00.000Z",
						payload: {
							operation: "emit",
							actorUserId: null,
							category: "signal",
							resource: "signal",
							signalSchemaSlug: "test.updated",
							signalSchemaPluginId: "plugin-1",
							properties: { title: "Snapshot" },
						},
						causation: {
							depth: 0,
							parentRunId: null,
							lane: "interactive",
							parentTriggerId: null,
							executionId: "command-1",
							source: "provider-refresh",
							rootExecutionId: "command-1",
							initiator: { id: null, kind: "system" },
						},
					},
				});

				expect(input.automation.payload).toEqual<unknown>({
					operation: "emit",
					actorUserId: null,
					category: "signal",
					resource: "signal",
					signalSchemaSlug: "test.updated",
					signalSchemaPluginId: "plugin-1",
					properties: { title: "Snapshot" },
				});
				expect(input.automation.hookMetadata).toEqual({ title: "Updated" });
			}),
		testTimeout,
	);
});

const signal = (properties: Readonly<Record<string, unknown>>) =>
	signalAutomationInput({
		properties,
		hookSlug: "test-notification",
		signalSchemaSlug: "count.changed",
	});

describe("signal notifications", () => {
	const notifications = signalNotification({
		"count.changed": {
			properties: Schema.Struct({ count: Schema.Finite }),
			notify: ({ count }) => ({ params: { count }, key: "notification.count" }),
		},
	});
	const notification = defineAutomation({
		run: notifications.run,
		slug: "test-notification",
		name: "Test notification",
		trigger: {
			targets: notifications.targets,
			inputProjection: { signal: { properties: ["count"] } },
		},
	});
	it("targets the emit of exactly the signals it formats", () => {
		expect(notifications.targets).toEqual([
			{
				operation: "emit",
				resource: "signal",
				owner: { kind: "self" },
				signalSchemaSlug: "count.changed",
			},
		]);
	});
	it.effect(
		"formats a signal's decoded properties and fails typed on properties it cannot decode",
		() =>
			Effect.gen(function* () {
				expect(yield* notification.run(yield* signal({ count: 2 }))).toEqual({
					changes: { notifications: [{ params: { count: 2 }, key: "notification.count" }] },
				});
				const failure = yield* Effect.flip(notification.run(yield* signal({ count: "two" })));
				expect(failure).toBeInstanceOf(SignalNotificationError);
				expect(failure.message).toContain("count.changed has invalid properties");
			}),
		testTimeout,
	);
});
