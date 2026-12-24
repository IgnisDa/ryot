import { expect } from "bun:test";

import { SandboxRunError } from "@ryot-io/contract/errors";
import {
	PluginConfigRevisionId,
	PluginId,
	PluginRevisionId,
	SandboxScriptId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { fixtureManifest } from "@ryot-io/contract/testing";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { jsonByteLength } from "@ryot-io/ts-utils/json";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer, Ref, Schema } from "effect";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { mutationAdmissionTestLayer } from "#modules/mutations/admission.test-support";
import { emptyScriptsDigest } from "#modules/scripts/authorization/principal.test-support";
import { makeWorkflowEngine } from "#testing/effect";

import { SandboxPluginScriptResolver } from "../registry/plugin-script-resolver";
import { SandboxRepository } from "../registry/repository";
import { SandboxWorkflowReferenceRepository } from "../registry/workflow-references";
import { ScriptExecutionService } from "./service";
import { SandboxWorkflowPinning } from "./workflow";
import { ScriptExecutionWorkflowPayload } from "./workflow-payload";

const scriptId = SandboxScriptId.make("script-id");
const executingUserId = UserId.make("user-1");
const storedScript = { id: scriptId, contentHash: "compiled-hash" };
const mockRepository = Layer.mock(SandboxRepository);

type WorkflowExecution = Parameters<WorkflowEngine["Service"]["execute"]>[1];

type ExecuteWorkflow = (
	...args: Parameters<WorkflowEngine["Service"]["execute"]>
) => Effect.Effect<unknown, string | SandboxRunError>;

class SandboxExecutorCalls extends Context.Service<
	SandboxExecutorCalls,
	{ readonly executions: Effect.Effect<ReadonlyArray<WorkflowExecution>> }
>()("@ryot-io/kernel-backend/modules/scripts/executions/service.test/SandboxExecutorCalls") {}

const makeServiceLayer = <Repository>(options: {
	readonly execute?: ExecuteWorkflow;
	readonly repository: Layer.Layer<Repository>;
}) =>
	Layer.unwrap(
		Effect.gen(function* () {
			const executions = yield* Ref.make<ReadonlyArray<WorkflowExecution>>([]);
			const respond = options.execute ?? (() => Effect.succeed(null));
			const execute: ExecuteWorkflow = (...args) =>
				Ref.update(executions, (all) => [...all, args[1]]).pipe(Effect.andThen(respond(...args)));
			return ScriptExecutionService.layer.pipe(
				Layer.provideMerge(SandboxWorkflowPinning.layer),
				Layer.provideMerge(
					Layer.mergeAll(
						mutationAdmissionTestLayer,
						options.repository,
						Layer.succeed(WorkflowEngine, makeWorkflowEngine({ execute })),
						Layer.mock(SandboxWorkflowReferenceRepository)({
							lockIngestionShared: () => Effect.void,
							registerInTransaction: () => Effect.succeed({ status: "registered" as const }),
						}),
						Layer.mock(SandboxPluginScriptResolver)({}),
						Layer.succeed(SandboxExecutorCalls, { executions: Ref.get(executions) }),
					),
				),
			);
		}),
	);

layer(
	makeServiceLayer({
		repository: mockRepository({}),
		execute: () =>
			Effect.fail(new SandboxRunError({ kind: "script-failure", message: "script failed" })),
	}),
)((test) => {
	test.effect(
		"returns a failure-bearing result when universal script execution fails",
		() =>
			Effect.gen(function* () {
				const service = yield* ScriptExecutionService;
				const result = yield* service.executeScript({
					scriptId,
					input: {},
					lane: "interactive",
					executionId: "script-execution",
					subject: { type: "user", userId: executingUserId },
				});
				expect(result).toEqual({
					logs: [],
					value: null,
					status: "completed",
					error: { phase: "execute", kind: "script-failure", message: "script failed" },
				});
				expect((yield* (yield* SandboxExecutorCalls).executions).at(-1)?.payload).toMatchObject({
					resultMode: "execution",
				});
			}),
		testTimeout,
	);
});

layer(makeServiceLayer({ repository: mockRepository({}) }))((test) => {
	test.effect(
		"rejects workflow input above the workflow limit before dispatch",
		() =>
			Effect.gen(function* () {
				const service = yield* ScriptExecutionService;
				const oversizedInput = "a".repeat(80 * 1024);
				const oversizedInputBytes = jsonByteLength(oversizedInput);
				if (oversizedInputBytes === null) {
					throw new Error("Expected oversized input to be JSON");
				}
				const exit = yield* Effect.exit(
					service.executeWorkflow({
						scriptId,
						lane: "interactive",
						input: oversizedInput,
						executionId: "oversized-workflow",
						subject: { type: "user", userId: executingUserId },
					}),
				);

				assertExitFails(
					exit,
					new SandboxRunError({
						kind: "invalid-input",
						message: `Sandbox definition context is ${oversizedInputBytes} UTF-8 bytes and exceeds 65536 UTF-8 bytes`,
					}),
				);
				expect(yield* (yield* SandboxExecutorCalls).executions).toHaveLength(0);
			}),
		testTimeout,
	);
});

const originalRevision = {
	ownerId: null,
	workflowScripts: {},
	scope: "system" as const,
	id: PluginId.make("fixture"),
	userBootstrapScriptSlugs: [],
	scriptsDigest: emptyScriptsDigest,
	packageId: fixtureManifest().metadata.packageId,
	revisionId: PluginRevisionId.make("fixture-revision-1"),
	configSchema: { fields: {}, unknownKeys: "strict" as const },
	configRevisionId: PluginConfigRevisionId.make("fixture-config-1"),
};
const replacementRevision = {
	...originalRevision,
	revisionId: PluginRevisionId.make("fixture-revision-2"),
	configRevisionId: PluginConfigRevisionId.make("fixture-config-2"),
};

type ExpectedRevision = Parameters<SandboxRepository["Service"]["getScriptPin"]>[1];

class RevisionPins extends Context.Service<
	RevisionPins,
	{
		readonly expectedRevisions: Effect.Effect<ReadonlyArray<ExpectedRevision>>;
		readonly activate: (revision: typeof originalRevision) => Effect.Effect<void>;
	}
>()("@ryot-io/kernel-backend/modules/scripts/executions/service.test/RevisionPins") {}

const revisionPinRepository = Layer.unwrap(
	Effect.gen(function* () {
		const active = yield* Ref.make(originalRevision);
		const expectedRevisions = yield* Ref.make<ReadonlyArray<ExpectedRevision>>([]);
		return Layer.merge(
			mockRepository({
				getScriptPin: (_scriptId, expectedRevision) =>
					Ref.update(expectedRevisions, (all) => [...all, expectedRevision]).pipe(
						Effect.andThen(Ref.get(active)),
						Effect.map((activeRevision) => ({
							scriptId,
							providerId: null,
							scriptSlug: "workflow",
							contentHash: storedScript.contentHash,
							metadata: { runtimeImports: [], kind: "workflow" as const },
							pluginRevision: expectedRevision ? originalRevision : activeRevision,
						})),
					),
			}),
			Layer.succeed(RevisionPins, {
				expectedRevisions: Ref.get(expectedRevisions),
				activate: (revision) => Ref.set(active, revision),
			}),
		);
	}),
);

layer(makeServiceLayer({ repository: revisionPinRepository }))((test) => {
	test.effect(
		"starts a pre-registered workflow with its admitted package and config revisions",
		() =>
			Effect.gen(function* () {
				const service = yield* ScriptExecutionService;
				const pins = yield* RevisionPins;
				const preRegistered = yield* service.preRegisterPluginWorkflow({
					scriptId,
					executingUserId,
					pluginId: "fixture",
					accountUserId: executingUserId,
					executionId: "pre-registered-workflow",
				});
				yield* pins.activate(replacementRevision);

				yield* service.executeWorkflow({
					scriptId,
					input: {},
					lane: "interactive",
					executionId: "pre-registered-workflow",
					pluginRevision: preRegistered.pluginRevision,
					subject: { type: "user", userId: executingUserId },
				});
				const startedPayload = yield* Schema.decodeUnknownEffect(ScriptExecutionWorkflowPayload)(
					(yield* (yield* SandboxExecutorCalls).executions).at(-1)?.payload,
				);
				const startedPin = yield* (yield* SandboxWorkflowPinning).establish(
					startedPayload,
					"pre-registered-workflow",
				);
				const expectedRevisions = yield* pins.expectedRevisions;

				expect(startedPayload.pluginRevision).toEqual(originalRevision);
				expect(startedPin.principal.pluginRevision).toEqual(originalRevision);
				expect(expectedRevisions).toHaveLength(2);
				expect(expectedRevisions[0]).toBeUndefined();
				expect(expectedRevisions[1]).toMatchObject({
					id: "fixture",
					revisionId: "fixture-revision-1",
					configRevisionId: "fixture-config-1",
				});
			}),
		testTimeout,
	);
});
