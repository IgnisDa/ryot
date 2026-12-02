import { expect } from "bun:test";

import type { SandboxFailureKind } from "@ryot-app/contract/errors";
import {
	AutomationPluginAfterRun,
	AutomationTrigger,
} from "@ryot-app/contract/modules/automations/lifecycle";
import { SANDBOX_FAILURE_KINDS } from "@ryot-app/contract/modules/scripts/wire";
import {
	AutomationHookSlug,
	AutomationRunId,
	AutomationTriggerId,
	PluginConfigRevisionId,
	PluginId,
	PluginRevisionId,
	SandboxScriptId,
	UserId,
} from "@ryot-app/contract/schema/brands";
import { emptySandboxExecutionMetadata } from "@ryot-app/contract/testing";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import { triggerFixture } from "./lifecycle.test-support";
import { classifyAutomationSandboxError, prepareAutomationInvocation } from "./run-job-live";

const trigger = triggerFixture();
const accountUserId = UserId.make("owner");
const run = AutomationPluginAfterRun.make({
	startedAt: null,
	hookName: "Hook",
	status: "queued",
	finishedAt: null,
	skipReason: null,
	triggerId: trigger.id,
	scriptSlug: "hook-script",
	queuedAt: trigger.createdAt,
	scriptContentHash: "hash-old",
	id: AutomationRunId.make("run"),
	pluginId: PluginId.make("plugin"),
	executionUserId: UserId.make("owner"),
	hookSlug: AutomationHookSlug.make("hook"),
	artifactsExpireAt: "2026-09-22T00:00:00.000Z",
	sandboxScriptId: SandboxScriptId.make("script-old"),
	pluginRevisionId: PluginRevisionId.make("revision-old"),
	pluginConfigRevisionId: PluginConfigRevisionId.make("config-old"),
});
const afterScript = {
	...emptySandboxExecutionMetadata,
	kind: "automation",
	slug: "hook-script",
	name: "Hook script",
	automationType: "automation",
	inputProjection: { signal: { properties: ["nested"] } },
} as const;
it.effect(
	"replays captured kernel collection observer targets without changing plugin write ownership",
	() =>
		Effect.gen(function* () {
			const target = {
				resource: "event",
				operation: "create",
				owner: { kind: "kernel" },
				eventSchemaSlug: "review",
				entitySchemaSlug: "collection",
			} as const;
			const capturedTargets = [target];
			const { owner: _owner, ...localTarget } = target;
			const item = {
				resource: "event",
				category: "change",
				operation: "create",
				after: {
					properties: {},
					id: "kernel-event",
					sessionEntityId: null,
					entityId: "collection",
					eventSchemaSlug: "review",
					eventSchemaPluginId: null,
					entitySchemaPluginId: null,
					createdAt: trigger.occurredAt,
					updatedAt: trigger.occurredAt,
					occurredAt: trigger.occurredAt,
					entitySchemaSlug: "collection",
				},
			};
			const batch = yield* Schema.decodeUnknownEffect(AutomationTrigger)({
				...trigger,
				kind: { resource: "event", category: "change", operation: "batch" },
				payload: {
					resource: "event",
					category: "change",
					operation: "batch",
					items: [
						item,
						{
							...item,
							after: {
								...item.after,
								id: "plugin-event",
								eventSchemaPluginId: run.pluginId,
								entitySchemaPluginId: run.pluginId,
							},
						},
					],
				},
			});
			const script = {
				...afterScript,
				inputProjection: { event: { properties: [], compareProperties: [] } },
			};
			const retained = yield* prepareAutomationInvocation(
				run,
				batch,
				run.id,
				script,
				accountUserId,
				undefined,
				capturedTargets,
			);
			expect(retained).toMatchObject({
				subject: { pluginId: run.pluginId, pluginRevisionId: run.pluginRevisionId },
				input: {
					automation: {
						payload: {
							items: [
								{
									after: {
										id: "kernel-event",
										eventSchemaPluginId: null,
										entitySchemaPluginId: null,
									},
								},
							],
						},
					},
				},
			});
			const current = yield* prepareAutomationInvocation(
				run,
				batch,
				run.id,
				script,
				accountUserId,
				undefined,
				[localTarget],
			);
			expect(current).toMatchObject({
				subject: { pluginId: run.pluginId },
				input: {
					automation: {
						payload: {
							items: [{ after: { id: "plugin-event", eventSchemaPluginId: run.pluginId } }],
						},
					},
				},
			});
			expect(
				yield* prepareAutomationInvocation(
					run,
					batch,
					run.id,
					script,
					accountUserId,
					undefined,
					capturedTargets,
				),
			).toEqual(retained);
		}),
	testTimeout,
);
const otherTrigger = AutomationTrigger.make({ ...trigger, id: AutomationTriggerId.make("other") });

it.effect(
	"passes inline canonical input, retained metadata and exact trusted revision identities",
	() =>
		Effect.gen(function* () {
			const prepared = yield* prepareAutomationInvocation(
				run,
				trigger,
				run.id,
				afterScript,
				accountUserId,
				{ retained: "metadata" },
			);
			expect(prepared).toEqual<unknown>({
				lane: "background",
				scriptId: "script-old",
				input: {
					automation: {
						runId: run.id,
						triggerId: trigger.id,
						hookSlug: run.hookSlug,
						executionUserId: "owner",
						payload: trigger.payload,
						causation: trigger.causation,
						occurredAt: trigger.occurredAt,
						hookMetadata: { retained: "metadata" },
					},
				},
				subject: {
					runId: run.id,
					stage: "after",
					pluginId: "plugin",
					triggerId: trigger.id,
					type: "automation-run",
					executionUserId: "owner",
					causation: trigger.causation,
					pluginRevisionId: "revision-old",
					accountUserId: UserId.make("owner"),
					pluginConfigRevisionId: "config-old",
				},
			});
			const kernel = yield* prepareAutomationInvocation(
				{
					...run,
					pluginId: null,
					executionUserId: null,
					pluginRevisionId: null,
					pluginConfigRevisionId: null,
				},
				trigger,
				run.id,
				afterScript,
				null,
			);
			expect(kernel.subject).toEqual<unknown>({
				...prepared.subject,
				pluginId: null,
				accountUserId: null,
				executionUserId: null,
				pluginRevisionId: null,
				pluginConfigRevisionId: null,
			});
		}),
	testTimeout,
);

it.effect(
	"prepares system execution with user attribution and rejects missing or mismatched user ownership",
	() =>
		Effect.gen(function* () {
			const attributed = {
				...trigger,
				causation: {
					...trigger.causation,
					initiator: { kind: "user" as const, id: UserId.make("importer") },
				},
			};
			const system = yield* prepareAutomationInvocation(
				{ ...run, executionUserId: null },
				attributed,
				run.id,
				afterScript,
				null,
			);
			expect(system.subject).toMatchObject({
				accountUserId: null,
				executionUserId: null,
				causation: attributed.causation,
			});
			const user = yield* prepareAutomationInvocation(
				run,
				attributed,
				run.id,
				afterScript,
				accountUserId,
			);
			expect(user.subject).toMatchObject({
				accountUserId,
				causation: attributed.causation,
				executionUserId: run.executionUserId,
			});
			for (const account of [null, UserId.make("importer")]) {
				const error = yield* Effect.flip(
					prepareAutomationInvocation(run, attributed, run.id, afterScript, account),
				);
				expect(error).toMatchObject({ kind: "invalid-input" });
			}
		}),
	testTimeout,
);

it.effect(
	"runs after hooks on the background lane whatever lane triggered them",
	() =>
		Effect.gen(function* () {
			const prepared = yield* prepareAutomationInvocation(
				run,
				{ ...trigger, causation: { ...trigger.causation, lane: "interactive" } },
				run.id,
				afterScript,
				accountUserId,
			);
			expect(prepared.lane).toBe("background");
			expect(prepared.subject).toMatchObject({
				stage: "after",
				causation: { lane: "interactive" },
			});
		}),
	testTimeout,
);

it.effect(
	"uses safe standard preparation diagnostics",
	() =>
		Effect.gen(function* () {
			const mismatch = yield* prepareAutomationInvocation(
				run,
				otherTrigger,
				run.id,
				afterScript,
				accountUserId,
			).pipe(Effect.flip);
			expect(mismatch).toMatchObject({
				kind: "invalid-input",
				message: "Automation input does not match the retained run",
			});
			const missingScript = yield* prepareAutomationInvocation(
				{ ...run, sandboxScriptId: null },
				trigger,
				run.id,
				afterScript,
				accountUserId,
			).pipe(Effect.flip);
			expect(missingScript).toMatchObject({
				kind: "missing-artifact",
				message: "Pinned automation script or hook declaration is unavailable",
			});

			const invalidProjection = yield* prepareAutomationInvocation(
				run,
				trigger,
				run.id,
				{
					...afterScript,
					inputProjection: {
						entity: { properties: [], compareProperties: [], parentEntityProperties: [] },
					},
				},
				accountUserId,
			).pipe(Effect.flip);
			expect(invalidProjection).toMatchObject({
				kind: "invalid-input",
				message:
					"Automation input projection for script 'hook-script' and hook 'hook' does not declare the retained trigger resource",
			});
		}),
	testTimeout,
);

const classify = (kind: SandboxFailureKind) =>
	classifyAutomationSandboxError({ kind, phase: "execute", message: "failed" });

it("classifies an operation rejection raised by an automation script as a business failure", () => {
	expect(
		classifyAutomationSandboxError({
			phase: "execute",
			message: "Not allowed",
			kind: "script-failure",
			data: { code: "operation-rejected", reason: { namespace: "test", key: "test.declined" } },
		}),
	).toBe("business-failure");
});

it("maps every sandbox failure kind onto its automation failure kind", () => {
	expect(classify("timeout")).toBe("sandbox-timeout");
	expect(classify("infrastructure")).toBe("sandbox-infrastructure");
	expect(classify("resource-unavailable")).toBe("resource-unavailable");
	expect(classify("invalid-input")).toBe("invalid-input");
	expect(classify("invalid-output")).toBe("invalid-output");
	expect(classify("missing-artifact")).toBe("missing-artifact");
	expect(classify("external-uncertain")).toBe("external-uncertain-outcome");
	expect(classify("script-failure")).toBe("business-failure");
	expect(SANDBOX_FAILURE_KINDS.map(classify)).toHaveLength(SANDBOX_FAILURE_KINDS.length);
});
