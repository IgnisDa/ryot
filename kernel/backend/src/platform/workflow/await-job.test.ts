import { expect } from "bun:test";

import { randomUuid } from "@ryot-app/testing/random";
import { layer } from "@voila.dev/effect-bun-test";
import { and, eq, isNull } from "drizzle-orm";
import { Deferred, Duration, Effect, Fiber, Layer, Schema } from "effect";
import { Workflow } from "effect/workflow";

import { DatabaseSession } from "#platform/db/session";
import { type DeferredCompletion, DeferredCompletions } from "#platform/jobs/completion";
import { makeJobKind } from "#platform/jobs/queue";
import { registerJobHandler } from "#platform/jobs/worker";
import { workflowStep } from "#schema/tables/workflow-executions";
import { isolatedDatabaseLayer } from "#testing/isolated-database";
import { runningPostgresWorkflowEngine } from "#testing/workflow-engine";

import { awaitCompletionWithin, awaitJob, JobFailed } from "./await-job";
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

const registered = new Map<string, Deferred.Deferred<DeferredCompletion>>();
const targetOf = (id: string) => {
	const target = registered.get(id) ?? Deferred.makeUnsafe<DeferredCompletion>();
	registered.set(id, target);
	return target;
};

const Expiring = Workflow.make("AwaitCompletionExpiring", {
	success: Schema.String,
	idempotencyKey: ({ id }) => id,
	payload: { id: Schema.String, expiresAfterMs: Schema.Finite },
});

const expiringLive = implementWorkflow(Expiring, ({ id, expiresAfterMs }) =>
	awaitCompletionWithin("decision", Duration.millis(expiresAfterMs), (target) =>
		Deferred.succeed(targetOf(id), target),
	).pipe(
		Effect.as("completed"),
		Effect.catchTag("CompletionExpired", () => Effect.succeed("expired")),
		Effect.catch((error) => Effect.succeed(`refused:${error}`)),
	),
);

const settlingLive = registerJobHandler(Settling, ({ value }) =>
	Effect.sync(() => runs.push(value)).pipe(
		Effect.andThen(value === "fails" ? Effect.fail("boom") : Effect.void),
	),
);

const engine = Layer.mergeAll(awaitingLive, expiringLive, settlingLive).pipe(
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

	test.effect("fails a wait with CompletionExpired once its durable clock fires first", () =>
		Effect.gen(function* () {
			const id = yield* randomUuid;
			expect(yield* Expiring.execute({ id, expiresAfterMs: 200 })).toBe("expired");
		}).pipe(Effect.timeout("10 seconds")),
	);

	test.effect("resumes a wait completed before its durable clock fires and disarms the clock", () =>
		Effect.gen(function* () {
			const id = yield* randomUuid;
			const session = yield* DatabaseSession;
			const execution = yield* Expiring.execute({ id, expiresAfterMs: 3_600_000 }).pipe(
				Effect.forkScoped,
			);
			const target = yield* Deferred.await(targetOf(id));
			yield* session.transaction((yield* DeferredCompletions).complete(target, "declined"));
			expect(yield* Fiber.join(execution)).toBe("refused:declined");
			const armed = yield* session.run((db) =>
				db
					.select()
					.from(workflowStep)
					.where(
						and(
							eq(workflowStep.executionId, target.executionId),
							eq(workflowStep.kind, "clock"),
							isNull(workflowStep.exit),
						),
					),
			);
			expect(armed).toEqual([]);
		}).pipe(Effect.scoped, Effect.timeout("10 seconds")),
	);
});
