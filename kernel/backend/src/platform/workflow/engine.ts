import { DbError } from "@ryot-app/contract/errors";
import type { UserId } from "@ryot-app/contract/schema/brands";
import { isObjectRecord } from "@ryot-app/ts-utils/predicates";
import {
	Context,
	DateTime,
	Duration,
	Effect,
	Exit,
	Fiber,
	Layer,
	Option,
	Schema,
	Scope,
} from "effect";
import { Activity, DurableDeferred, Workflow } from "effect/workflow";
import {
	type Encoded as WorkflowEngineEncoded,
	makeUnsafe,
	WorkflowEngine,
	WorkflowInstance,
} from "effect/workflow/WorkflowEngine";

import { DatabaseSession } from "#platform/db/session";
import { DeferredCompletions } from "#platform/jobs/completion";
import { JobQueue, makeJobKind } from "#platform/jobs/queue";
import { CurrentJobId, registerJobHandler } from "#platform/jobs/worker";

import { WorkflowAccountRejected, WorkflowAccounts, WorkflowAdmissionAccount } from "./account";
import { type StepRow, WorkflowEngineStore } from "./engine-store";
import {
	settledNotificationStatement,
	WorkflowExecutionNotifications,
} from "./execution-notifications";
import { WorkflowExecutionExpired, WorkflowIdentity } from "./identity";
import {
	provideForgetWorkflowSteps,
	WorkflowCheckpoint,
	WorkflowCodecs,
	WorkflowStepScope,
} from "./scope";

// The interrupt is recorded as this deferred, so kernel code can read it through `deferredResult`.
const InterruptSignal = DurableDeferred.make("Workflow/InterruptSignal");
// Recorded beside the interrupt signal when an interrupt must also replace a normal completion.
const InterruptUnsafeSignal = DurableDeferred.make("Workflow/InterruptUnsafeSignal");

/**
 * Runs one execution until it completes or suspends. Its key is the execution, so at most one runs at a
 * time and wakes queued while it runs collapse into one more activation.
 */
export const WorkflowActivationJob = makeJobKind("workflow-activation", {
	concurrency: 64,
	maxAttempts: 100,
	payload: WorkflowIdentity,
	backoff: Duration.seconds(1),
});

const AnyOrVoid = Schema.Union([Schema.Any, Schema.Void]);
const ExitJson = Schema.toCodecJson(Schema.Exit(AnyOrVoid, AnyOrVoid, Schema.Any));
const ActivityResultJson = Schema.toCodecJson(
	Workflow.Result({ error: AnyOrVoid, success: AnyOrVoid }),
);
// Stored JSON drops `undefined`, so a void success or failure loses its `value` or `error` key.
const restoreExit = (json: unknown): unknown => {
	if (!isObjectRecord(json)) {
		return json;
	}
	if (json["_tag"] === "Success") {
		return { value: undefined, ...json };
	}
	return json["_tag"] === "Failure" && Array.isArray(json["cause"])
		? {
				...json,
				cause: json["cause"].map((reason: unknown) =>
					isObjectRecord(reason) && reason["_tag"] === "Fail"
						? { error: undefined, ...reason }
						: reason,
				),
			}
		: json;
};
const encodeExit = (exit: Exit.Exit<unknown, unknown>) =>
	Schema.encodeEffect(ExitJson)(exit).pipe(Effect.orDie);
const decodeExit = (json: unknown) =>
	Schema.decodeUnknownEffect(ExitJson)(restoreExit(json)).pipe(Effect.orDie);
const encodeActivityResult = (result: Result) =>
	Schema.encodeEffect(ActivityResultJson)(result).pipe(Effect.orDie);
const decodeActivityResult = (json: unknown) =>
	Schema.decodeUnknownEffect(ActivityResultJson)(
		isObjectRecord(json) && json["_tag"] === "Complete"
			? { ...json, exit: restoreExit(json["exit"]) }
			: json,
	).pipe(Effect.orDie);

type Result = Workflow.Result<unknown, unknown>;
type Execute = (
	payload: object,
	executionId: string,
) => Effect.Effect<unknown, unknown, WorkflowEngine | WorkflowInstance>;
type ExecuteOptions<Discard extends boolean> = { readonly discard: Discard } & Omit<
	Parameters<WorkflowEngineEncoded["execute"]>[1],
	"discard"
>;

const keyOf = ({ executionId, workflowName }: WorkflowIdentity) =>
	JSON.stringify([workflowName, executionId]);
const activityKey = (name: string, attempt: number) => `${name}/${attempt}`;
const isInterrupt = (deferredName: string) =>
	deferredName === InterruptSignal.name || deferredName === InterruptUnsafeSignal.name;

type Registration = {
	readonly execute: Execute;
	readonly workflow: Workflow.Any;
	readonly codecs: undefined | WorkflowCodecs;
};

// The in-memory state of an execution while its activation runs in this process.
type Activation = {
	checkpoint: unknown;
	interrupted: boolean;
	account: null | UserId;
	resumeRequested: boolean;
	interruptedUnsafe: boolean;
	readonly codecs: WorkflowCodecs;
	readonly identity: WorkflowIdentity;
	readonly activities: Map<string, Result>;
	readonly instance: WorkflowInstance["Service"];
	readonly deferreds: Map<string, Exit.Exit<unknown, unknown>>;
};

const expired = (identity: WorkflowIdentity) => Effect.die(new WorkflowExecutionExpired(identity));

const rejected = (message: string) => Effect.die(new WorkflowAccountRejected({ message }));

export const makePostgresWorkflowEngine = Effect.gen(function* () {
	const jobs = yield* JobQueue;
	const session = yield* DatabaseSession;
	const store = yield* WorkflowEngineStore;
	const notifications = yield* WorkflowExecutionNotifications;

	const workflows = new Map<string, Registration>();
	const running = new Map<string, Activation>();

	// Engine statements never join a caller's transaction; the engine decides what commits together.
	const own = <A>(work: Effect.Effect<A, DbError>) => session.detached(work).pipe(Effect.orDie);
	const ownTransaction = <A>(work: Effect.Effect<A, DbError>) => own(session.transaction(work));

	// Every wake is an activation job; a wake queued while one runs or waits joins it.
	const wake = (identity: WorkflowIdentity, runAt?: Date) =>
		jobs
			.enqueue(WorkflowActivationJob, identity, {
				key: keyOf(identity),
				...(runAt === undefined ? {} : { runAt }),
			})
			.pipe(Effect.catchTag("SchemaError", Effect.die), Effect.asVoid);

	const unadmitted = Effect.die(
		new DbError({ message: "Workflow message has no admitted execution" }),
	);
	const codecsOf = (tag: string) => {
		const codecs = workflows.get(tag)?.codecs;
		return codecs
			? Effect.succeed(codecs)
			: Effect.die(`Workflow ${tag} must be registered with implementWorkflow`);
	};

	const loadSteps = Effect.fnUntraced(function* (
		activation: Activation,
		rows: ReadonlyArray<StepRow>,
	) {
		for (const row of rows) {
			if (row.kind === "activity" && row.exit !== null) {
				activation.activities.set(
					activityKey(row.name, row.attempt),
					yield* decodeActivityResult(row.exit),
				);
			} else if (row.kind === "deferred" && row.exit !== null) {
				activation.deferreds.set(row.name, yield* decodeExit(row.exit));
			} else if (row.kind === "clock" && row.exit !== null) {
				activation.deferreds.set(`DurableClock/${row.name}`, yield* decodeExit(row.exit));
			}
		}
		activation.interrupted ||= activation.deferreds.has(InterruptSignal.name);
		activation.interruptedUnsafe ||= activation.deferreds.has(InterruptUnsafeSignal.name);
	});

	// Writes a deferred's exit, first write winning, and queues the execution's activation. An interrupt
	// also wakes a run suspended after a failure.
	const recordDeferred = Effect.fnUntraced(function* (
		identity: WorkflowIdentity,
		deferredName: string,
		exit: Exit.Exit<unknown, unknown>,
		wakes: boolean,
	) {
		const written = yield* store.writeStep({
			identity,
			attempt: 0,
			kind: "deferred",
			name: deferredName,
			exit: yield* encodeExit(exit),
		});
		if (written.written && wakes) {
			if (isInterrupt(deferredName)) {
				yield* store.clearFailure(identity);
			}
			yield* wake(identity);
		}
		return written;
	});

	const settle = Effect.fnUntraced(function* (
		activation: Activation,
		parent: undefined | WorkflowIdentity,
		result: Result,
	) {
		const { identity } = activation;
		if (result._tag === "Suspended") {
			const failed = result.failed === true;
			// A suspended run waits for its earliest clock unless something wakes it sooner.
			yield* ownTransaction(
				Effect.gen(function* () {
					yield* store.suspend(identity, failed ? "failed" : "waiting");
					// A resume during the run is seen here, or waits for this row lock and then clears the failure.
					if (failed && activation.resumeRequested) {
						yield* store.clearFailure(identity);
					}
					const fireAt = failed ? null : yield* store.nextClock(identity);
					if (fireAt !== null) {
						yield* wake(identity, fireAt);
					}
				}),
			);
			return;
		}
		const encoded = yield* activation.codecs.encodeResult(result).pipe(Effect.orDie);
		const completedAt = DateTime.toDate(yield* DateTime.now);
		yield* ownTransaction(
			Effect.gen(function* () {
				const completed = yield* store.complete({
					identity,
					completedAt,
					result: encoded,
					succeeded: result.exit._tag === "Success",
				});
				if (completed && parent) {
					yield* wake(parent);
				}
			}),
		);
		yield* notifications.publish(identity).pipe(Effect.ignore);
	});

	const runActivation = (activation: Activation, registration: Registration, payload: object) => {
		const { identity, instance } = activation;
		return registration.execute(payload, identity.executionId).pipe(
			Effect.onExit((exit) => {
				// Safe interrupts take effect only when the run would suspend; unsafe interrupts also
				// survive a replay that completes normally.
				if (
					!activation.interrupted ||
					(!activation.interruptedUnsafe &&
						!instance.suspended &&
						!instance.abandoned &&
						!(
							Context.get(instance.workflow.annotations, Workflow.SuspendOnFailure) &&
							Exit.isFailure(exit)
						))
				) {
					return Effect.void;
				}
				instance.interrupted = true;
				instance.suspended = false;
				return Effect.andThen(
					own(store.clearClocks(identity)),
					Effect.withFiber((fiber) => Effect.interruptible(Fiber.interrupt(fiber))),
				);
			}),
			Workflow.intoResult,
			Effect.provideService(WorkflowInstance, instance),
			Effect.provideService(WorkflowEngine, engine),
			Effect.provideService(WorkflowAdmissionAccount, undefined),
			// The body works for its execution, not its activation job; the execution's account check guards its writes.
			Effect.provideService(CurrentJobId, null),
			Effect.provideService(WorkflowCheckpoint, {
				load: Effect.sync(() => activation.checkpoint),
				save: Effect.fnUntraced(function* (value, completedScope) {
					const prefix = `${completedScope}/`;
					if (!(yield* own(store.saveCheckpoint(identity, value, prefix)))) {
						return yield* expired(identity);
					}
					activation.checkpoint = value;
					for (const key of activation.activities.keys()) {
						if (key.startsWith(prefix)) {
							activation.activities.delete(key);
						}
					}
					for (const key of activation.deferreds.keys()) {
						if (key.startsWith(prefix)) {
							activation.deferreds.delete(key);
							instance.completedDeferreds.delete(key);
							instance.awaitedDeferreds.delete(key);
						}
					}
					return undefined;
				}, Effect.uninterruptible),
			}),
			provideForgetWorkflowSteps((prefix) =>
				own(store.forgetActivities(identity, prefix)).pipe(
					Effect.andThen(
						Effect.sync(() => {
							for (const key of activation.activities.keys()) {
								if (key.startsWith(prefix)) {
									activation.activities.delete(key);
								}
							}
						}),
					),
				),
			),
		);
	};

	// The activation job's handler. Crash recovery is the job worker's: a running activation is queued
	// again at startup.
	const activate = Effect.fnUntraced(function* (identity: WorkflowIdentity) {
		const row = yield* own(store.find(identity));
		if (row?.status !== "active" || row.payload === null) {
			return yield* Effect.void;
		}
		const registration = workflows.get(identity.workflowName);
		const payload =
			registration?.codecs === undefined
				? Option.none()
				: yield* Effect.option(registration.codecs.decodePayload(row.payload));
		if (registration?.codecs === undefined || Option.isNone(payload)) {
			// No later attempt could run it either.
			return yield* Effect.logWarning("workflow activation cannot load its execution").pipe(
				Effect.annotateLogs(identity),
			);
		}
		yield* own(store.fireDueClocks(identity, yield* encodeExit(Exit.void)));
		// Parent of the run's scope. A suspended run is abandoned, so closing it skips its finalizers.
		const scope = Scope.makeUnsafe();
		const activation: Activation = {
			identity,
			interrupted: false,
			deferreds: new Map(),
			activities: new Map(),
			resumeRequested: false,
			interruptedUnsafe: false,
			checkpoint: row.checkpoint,
			account: row.accountUserId,
			codecs: registration.codecs,
			instance: WorkflowInstance.initial(registration.workflow, identity.executionId, {
				scope: Scope.forkUnsafe(scope),
			}),
		};
		yield* loadSteps(activation, yield* own(store.steps(identity)));
		// A run suspended after a failure waits for `resume` or an interrupt.
		if (row.suspension === "failed" && !activation.interrupted) {
			return yield* Scope.close(scope, Exit.void);
		}
		const key = keyOf(identity);
		running.set(key, activation);
		return yield* Effect.gen(function* () {
			const result = yield* runActivation(activation, registration, payload.value).pipe(
				Effect.onExit((exit) => {
					activation.instance.abandoned ||= Exit.isSuccess(exit) && exit.value._tag === "Suspended";
					return Scope.close(scope, Exit.void);
				}),
			);
			yield* settle(
				activation,
				row.parentWorkflowName !== null && row.parentExecutionId !== null
					? { executionId: row.parentExecutionId, workflowName: row.parentWorkflowName }
					: undefined,
				result,
			);
		}).pipe(Effect.ensuring(Effect.sync(() => running.delete(key))));
	});

	const deferredDone = Effect.fnUntraced(function* (options: {
		readonly executionId: string;
		readonly workflowName: string;
		readonly deferredName: string;
		readonly exit: Exit.Exit<unknown, unknown>;
	}): Effect.fn.Return<void> {
		const identity = { executionId: options.executionId, workflowName: options.workflowName };
		const interrupt = isInterrupt(options.deferredName);
		const activation = running.get(keyOf(identity));
		const current = yield* Effect.serviceOption(WorkflowInstance);
		if (Option.isSome(current) && current.value.executionId === options.executionId && !interrupt) {
			current.value.completedDeferreds.add(options.deferredName);
		}
		// A run that completes its own deferred reads it from its cache if it awaits it later.
		// Activities run with their own instance, so their completions still wake the run.
		const run = activation?.instance;
		const wakes =
			interrupt ||
			run === undefined ||
			!run.completedDeferreds.has(options.deferredName) ||
			run.awaitedDeferreds.has(options.deferredName);
		const written = yield* ownTransaction(
			recordDeferred(identity, options.deferredName, options.exit, wakes),
		);
		if (!written.admitted) {
			return yield* unadmitted;
		}
		if (written.rootExpired) {
			return yield* expired(identity);
		}
		if (!written.written || !activation) {
			return yield* Effect.void;
		}
		if (!activation.deferreds.has(options.deferredName)) {
			activation.deferreds.set(options.deferredName, options.exit);
		}
		activation.interrupted ||= interrupt;
		activation.interruptedUnsafe ||= options.deferredName === InterruptUnsafeSignal.name;
		return yield* Effect.void;
	});

	const run = Effect.fnUntraced(function* (
		workflow: Workflow.Any,
		options: ExecuteOptions<boolean>,
	): Effect.fn.Return<Result | undefined> {
		if (!workflows.has(workflow._tag)) {
			return yield* Effect.die(`Workflow ${workflow._tag} is not registered`);
		}
		const identity = { workflowName: workflow._tag, executionId: options.executionId };
		const account = yield* WorkflowAdmissionAccount;
		const parent = options.parent
			? { executionId: options.parent.executionId, workflowName: options.parent.workflow._tag }
			: undefined;
		const codecs = yield* codecsOf(workflow._tag);
		const payload = yield* codecs.encodePayload(options.payload).pipe(Effect.orDie);
		// A new execution and its first activation commit together.
		const admitted = yield* ownTransaction(
			Effect.gen(function* () {
				const admission = yield* store.admit({ parent, account, payload, identity });
				if (admission.inserted) {
					yield* wake(identity);
				}
				return admission;
			}),
		);
		if (admitted.rejected) {
			return yield* rejected("Mutation command belongs to a retired account");
		}
		let row = admitted.row;
		const parentRow = parent && !admitted.inserted ? yield* own(store.find(parent)) : undefined;
		if (parent && !admitted.inserted && !parentRow) {
			return yield* Effect.die(new DbError({ message: "Workflow parent execution is missing" }));
		}
		if (!row || row.rootExpired) {
			return yield* expired(identity);
		}
		if (
			parentRow &&
			(row.rootWorkflowName !== parentRow.rootWorkflowName ||
				row.rootExecutionId !== parentRow.rootExecutionId)
		) {
			return yield* Effect.die(
				new DbError({ message: "Workflow execution belongs to another root" }),
			);
		}
		if (account && !admitted.inserted && row.accountUserId !== account) {
			if (row.accountUserId !== null || !(yield* own(store.adopt(identity, account)))) {
				return yield* rejected("Workflow belongs to another account");
			}
			row = { ...row, accountUserId: account };
		}
		if (row.status !== "active") {
			return options.discard
				? undefined
				: yield* codecs.decodeResult(row.result).pipe(Effect.orDie);
		}
		if (options.discard) {
			return undefined;
		}
		// The execution runs in its own activation; a parent suspends until the child's completion wakes it.
		return new Workflow.Suspended(row.suspension === "failed" ? { failed: true } : {});
	});

	// The interface types the result by `discard`; the overload states that contract.
	function execute<const Discard extends boolean>(
		workflow: Workflow.Any,
		options: ExecuteOptions<Discard>,
	): Effect.Effect<Discard extends true ? void : Result>;
	function execute(
		workflow: Workflow.Any,
		options: ExecuteOptions<boolean>,
	): Effect.Effect<void | Result> {
		return run(workflow, options);
	}

	const interrupt = Effect.fnUntraced(function* (
		workflow: Workflow.Any,
		executionId: string,
		signals: ReadonlyArray<DurableDeferred.Any>,
	) {
		const row = yield* own(store.find({ executionId, workflowName: workflow._tag }));
		if (row?.status !== "active") {
			return;
		}
		for (const signal of signals) {
			yield* deferredDone({
				executionId,
				exit: Exit.void,
				deferredName: signal.name,
				workflowName: workflow._tag,
			});
		}
	});

	const engine: WorkflowEngine["Service"] = makeUnsafe({
		register: (workflow, body) =>
			Effect.sync(() => {
				workflows.set(workflow._tag, {
					workflow,
					execute: body,
					codecs: Context.get(workflow.annotations, WorkflowCodecs),
				});
			}),

		execute,

		awaitComplete: (workflow, executionId) =>
			Effect.scoped(
				Effect.gen(function* () {
					const identity = { executionId, workflowName: workflow._tag };
					const settled = yield* notifications.listen(identity);
					const row = yield* own(store.find(identity));
					if (row?.status === "active") {
						yield* settled;
					}
				}),
			),

		poll: Effect.fnUntraced(function* (workflow, executionId) {
			const row = yield* own(store.find({ executionId, workflowName: workflow._tag }));
			if (!row) {
				return Option.none();
			}
			if (row.status !== "active") {
				const codecs =
					workflows.get(workflow._tag)?.codecs ?? Context.get(workflow.annotations, WorkflowCodecs);
				if (!codecs) {
					return yield* Effect.die(`Workflow ${workflow._tag} has no result codec`);
				}
				return Option.some(yield* codecs.decodeResult(row.result).pipe(Effect.orDie));
			}
			return row.suspension === null
				? Option.none()
				: Option.some(new Workflow.Suspended(row.suspension === "failed" ? { failed: true } : {}));
		}),

		interrupt: (workflow, executionId) => interrupt(workflow, executionId, [InterruptSignal]),

		// The current run stops at its next activity; a run that then completes normally is still interrupted.
		interruptUnsafe: (workflow, executionId) =>
			interrupt(workflow, executionId, [InterruptUnsafeSignal, InterruptSignal]),

		resume: (workflow, executionId) =>
			Effect.suspend(() => {
				const identity = { executionId, workflowName: workflow._tag };
				const activation = running.get(keyOf(identity));
				if (activation) {
					activation.resumeRequested = true;
				}
				return ownTransaction(
					Effect.gen(function* () {
						if ((yield* store.find(identity))?.status === "active") {
							yield* store.clearFailure(identity);
							yield* wake(identity);
						}
					}),
				);
			}),

		activityExecute: Effect.fnUntraced(function* (activity, attempt) {
			const instance = yield* WorkflowInstance;
			const identity = { executionId: instance.executionId, workflowName: instance.workflow._tag };
			const activation = running.get(keyOf(identity));
			const name = (yield* WorkflowStepScope) + activity.name;
			const key = activityKey(name, attempt);
			const stored = activation?.activities.get(key);
			if (stored) {
				return stored;
			}
			// A pending interrupt replays only to rebuild compensations, so it must not run new
			// activities. Finalizers run once `interrupted` is set.
			if (activation?.interrupted && !instance.interrupted) {
				return new Workflow.Suspended({});
			}
			const activityInstance = WorkflowInstance.initial(instance.workflow, instance.executionId, {
				awaitedDeferreds: instance.awaitedDeferreds,
			});
			activityInstance.interrupted = instance.interrupted;
			const result = yield* activity.executeEncoded.pipe(
				Workflow.intoResult,
				Effect.provideService(WorkflowInstance, activityInstance),
				Effect.provideService(Activity.CurrentAttempt, attempt),
				Effect.uninterruptible,
			);
			if (result._tag === "Suspended") {
				return result;
			}
			const written = yield* own(
				store.writeStep({
					name,
					attempt,
					identity,
					kind: "activity",
					exit: yield* encodeActivityResult(result),
				}),
			);
			if (written.rootExpired) {
				return yield* expired(identity);
			}
			if (!written.admitted) {
				return yield* unadmitted;
			}
			activation?.activities.set(key, result);
			return result;
		}),

		deferredResult: Effect.fnUntraced(function* (deferred) {
			const instance = yield* WorkflowInstance;
			const identity = { executionId: instance.executionId, workflowName: instance.workflow._tag };
			const activation = running.get(keyOf(identity));
			if (activation) {
				return Option.fromNullishOr(activation.deferreds.get(deferred.name));
			}
			const row = (yield* own(store.steps(identity))).find(
				(step) => step.kind === "deferred" && step.name === deferred.name && step.exit !== null,
			);
			return row ? Option.some(yield* decodeExit(row.exit)) : Option.none();
		}),

		deferredDone,

		// The clock fires when an activation runs at or after it; the run's suspension queues that one.
		scheduleClock: Effect.fnUntraced(function* (workflow, options) {
			const identity = { workflowName: workflow._tag, executionId: options.executionId };
			const fireAt = DateTime.toDate(
				DateTime.addDuration(yield* DateTime.now, options.clock.duration),
			);
			const written = yield* own(
				store.writeStep({
					fireAt,
					identity,
					attempt: 0,
					kind: "clock",
					exit: undefined,
					name: options.clock.name,
				}),
			);
			if (written.rootExpired) {
				return yield* expired(identity);
			}
			if (!written.admitted) {
				return yield* unadmitted;
			}
			return yield* Effect.void;
		}, Effect.uninterruptible),
	});

	// An execution whose activation failed for good fails as a run that died does, waking its parent.
	const failActivation = Effect.fnUntraced(function* (identity: WorkflowIdentity, error: string) {
		const row = yield* store.find(identity);
		if (row?.status !== "active") {
			return;
		}
		// Startup recovery runs before workflows register, so the generic codec encodes the defect.
		const result = yield* encodeActivityResult(new Workflow.Complete({ exit: Exit.die(error) }));
		const completed = yield* store.complete({
			result,
			identity,
			succeeded: false,
			completedAt: DateTime.toDate(yield* DateTime.now),
		});
		if (!completed) {
			return;
		}
		if (row.parentWorkflowName !== null && row.parentExecutionId !== null) {
			yield* wake({ executionId: row.parentExecutionId, workflowName: row.parentWorkflowName });
		}
		yield* session.run((db) => db.execute(settledNotificationStatement(identity)));
	});

	yield* Layer.build(
		registerJobHandler(
			WorkflowActivationJob,
			(identity: WorkflowIdentity) => activate(identity),
			failActivation,
		),
	);

	const accounts = WorkflowAccounts.of({
		listActive: (userId) => own(store.listAccountExecutions(userId)),
		adopt: Effect.fnUntraced(function* (account) {
			const instance = yield* WorkflowInstance;
			const identity = { executionId: instance.executionId, workflowName: instance.workflow._tag };
			const activation = running.get(keyOf(identity));
			if (account === null || !activation || activation.account === account) {
				return yield* Effect.void;
			}
			if (activation.account !== null || !(yield* own(store.adopt(identity, account)))) {
				return yield* new DbError({
					message:
						activation.account === null
							? "Mutation command belongs to a retired account"
							: "Workflow belongs to another account",
				});
			}
			activation.account = account;
			return yield* Effect.void;
		}),
	});

	const completions = DeferredCompletions.of({
		complete: (target, error) =>
			recordDeferred(
				{ executionId: target.executionId, workflowName: target.workflowName },
				target.deferredName,
				error === null ? Exit.void : Exit.fail(error),
				true,
			).pipe(Effect.asVoid),
	});

	return Context.make(WorkflowEngine, engine).pipe(
		Context.add(WorkflowAccounts, accounts),
		Context.add(DeferredCompletions, completions),
	);
});

export const PostgresWorkflowEngine = Layer.effectContext(makePostgresWorkflowEngine).pipe(
	Layer.provide(WorkflowEngineStore.layer),
);
