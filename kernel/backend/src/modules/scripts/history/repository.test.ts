import { describe, expect } from "bun:test";

import { SandboxScriptId } from "@ryot-app/contract/schema/brands";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { revisionDatabaseLayer } from "#modules/plugins/packages/revision.test-support";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import { ScriptRunRepository } from "./repository";

const started = new Date("2026-09-15T00:00:00.000Z");
const restarted = new Date("2026-09-15T00:01:00.000Z");
const finished = new Date("2026-09-15T00:02:00.000Z");
const run = {
	pluginId: null,
	executionUserId: null,
	pluginRevisionId: null,
	id: "workflow-execution",
	scriptContentHash: "hash",
	kind: "workflow" as const,
	pluginConfigRevisionId: null,
	scriptSlug: "kernel.workflow",
	sandboxScriptId: SandboxScriptId.make("kernel-script"),
};
const outcome = { logs: [], error: null, timing: null, output: "done", failureKind: null };

describe("ScriptRunRepository", () => {
	layer(ScriptRunRepository.layer.pipe(Layer.provideMerge(revisionDatabaseLayer)))((test) => {
		test.effect(
			"records a workflow run once and keeps its first settlement",
			() =>
				Effect.gen(function* () {
					const runs = yield* ScriptRunRepository;
					yield* (yield* DatabaseSession).run((db) =>
						db
							.insert(tables.sandboxScript)
							.values({
								name: "Workflow",
								source: "source",
								id: "kernel-script",
								contentHash: "hash",
								compiledCode: "code",
								slug: "kernel.workflow",
								metadata: { kind: "workflow", runtimeImports: [] },
							}),
					);
					yield* runs.startWorkflow(run, started);
					yield* runs.startWorkflow(run, restarted);
					expect(yield* runs.findById(run.id)).toMatchObject({
						triggerId: null,
						kind: "workflow",
						finishedAt: null,
						status: "running",
						queuedAt: started.toISOString(),
						startedAt: started.toISOString(),
						artifactsExpireAt: started.toISOString(),
					});
					yield* runs.finishWorkflow(run.id, "succeeded", outcome, finished);
					yield* runs.finishWorkflow(
						run.id,
						"failed",
						{
							...outcome,
							output: null,
							failureKind: "sandbox-timeout",
							error: { message: "late", code: "sandbox-timeout" },
						},
						restarted,
					);
					expect(yield* runs.findById(run.id)).toMatchObject({
						error: null,
						output: "done",
						status: "succeeded",
						finishedAt: finished.toISOString(),
					});
				}),
			testTimeout,
		);

		test.effect(
			"keeps an output with a NUL character exactly as the script returned it",
			() =>
				Effect.gen(function* () {
					const runs = yield* ScriptRunRepository;
					yield* (yield* DatabaseSession).run((db) =>
						db
							.insert(tables.sandboxScript)
							.values({
								name: "Binary",
								source: "source",
								contentHash: "hash",
								id: "binary-script",
								compiledCode: "code",
								slug: "kernel.binary",
								metadata: { kind: "workflow", runtimeImports: [] },
							}),
					);
					const binary = {
						...run,
						id: "binary-execution",
						scriptSlug: "kernel.binary",
						sandboxScriptId: SandboxScriptId.make("binary-script"),
					};
					const output = { nested: ["\u0000"], thumbnail: "\u00ff\u00d8\u0000JFIF" };
					yield* runs.startWorkflow(binary, started);
					yield* runs.finishWorkflow(binary.id, "succeeded", { ...outcome, output }, finished);
					expect(yield* runs.findById(binary.id)).toMatchObject({ output, status: "succeeded" });
				}),
			testTimeout,
		);
	});
});
