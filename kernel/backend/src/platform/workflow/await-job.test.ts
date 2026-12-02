import { expect } from "bun:test";

import { randomUuid } from "@ryot-app/testing/random";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer, Schema } from "effect";
import { Workflow } from "effect/workflow";

import { makeJobKind } from "#platform/jobs/queue";
import { registerJobHandler } from "#platform/jobs/worker";
import { isolatedDatabaseLayer } from "#testing/isolated-database";
import { runningPostgresWorkflowEngine } from "#testing/workflow-engine";

import { awaitJob, JobFailed } from "./await-job";
import { implementWorkflow } from "./scope";

const Payload = Schema.Struct({ value: Schema.String });
const Settling = makeJobKind("await-job-settling", { payload: Payload });

const runs: Array<string> = [];

const Awaiting = Workflow.make("AwaitJobAwaiting", {
	error: JobFailed,
	success: Schema.String,
	idempotencyKey: ({ id }) => id,
	payload: { id: Schema.String, fails: Schema.Boolean },
});

const awaitingLive = implementWorkflow(Awaiting, ({ id, fails }) =>
	awaitJob(Settling, { value: fails ? "fails" : id }, { id, maxAttempts: 1 }).pipe(
		Effect.as(`settled:${id}`),
	),
);

const settlingLive = registerJobHandler(Settling, ({ value }) =>
	Effect.sync(() => runs.push(value)).pipe(
		Effect.andThen(value === "fails" ? Effect.fail("boom") : Effect.void),
	),
);

const engine = Layer.merge(awaitingLive, settlingLive).pipe(
	Layer.provideMerge(runningPostgresWorkflowEngine),
	Layer.provideMerge(isolatedDatabaseLayer("await_job")),
);

layer(engine, { excludeTestServices: true })((test) => {
	test.effect("resumes the workflow once its job succeeds", () =>
		Effect.gen(function* () {
			const id = yield* randomUuid;
			expect(yield* Awaiting.execute({ id, fails: false })).toBe(`settled:${id}`);
			expect(runs.filter((value) => value === id)).toHaveLength(1);
		}).pipe(Effect.timeout("10 seconds")),
	);

	test.effect("fails the workflow once its job fails its last attempt", () =>
		Effect.gen(function* () {
			const id = yield* randomUuid;
			const failure = yield* Effect.flip(Awaiting.execute({ id, fails: true }));
			expect(failure).toBeInstanceOf(JobFailed);
			expect(failure.message).toContain("boom");
		}).pipe(Effect.timeout("10 seconds")),
	);
});
