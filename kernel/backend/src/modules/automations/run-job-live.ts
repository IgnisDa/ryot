import type { DbError, SandboxFailureKind } from "@ryot-app/contract/errors";
import {
	AutomationAfterPayload,
	type AutomationFailureKind,
	AutomationInput,
	type AutomationRun,
	type AutomationTrigger,
	ExecutionLane,
} from "@ryot-app/contract/modules/automations/lifecycle";
import { type ChangeSet, ChangesOutput } from "@ryot-app/contract/modules/changes/change-set";
import type { PluginHook } from "@ryot-app/contract/modules/plugins/manifest";
import {
	definitionOwner,
	definitionOwnerPluginId,
} from "@ryot-app/contract/modules/plugins/references";
import { StampedSandboxBoundaryReason } from "@ryot-app/contract/modules/scripts/boundary-reason";
import {
	SandboxExecutionSubject,
	SandboxScriptManifest,
	type SandboxScriptManifest as SandboxScriptManifestType,
} from "@ryot-app/contract/modules/scripts/schemas";
import {
	AutomationExecutionId,
	type AutomationRunId,
	SandboxScriptId,
	type UserId,
} from "@ryot-app/contract/schema/brands";
import { JsonValue } from "@ryot-app/contract/schema/json";
import { sha256Base64Url } from "@ryot-app/ts-utils/crypto";
import { jsonValueEquals } from "@ryot-app/ts-utils/json";
import { eq } from "drizzle-orm";
import { Context, DateTime, Effect, Layer, Schema } from "effect";

import { automationRunSubject } from "#modules/automations/lifecycle/command";
import { AccountAdmission } from "#modules/mutations/account-admission";
import type { ScriptExecutionPrincipal } from "#modules/scripts/authorization/principal";
import {
	registerSandboxJobHandler,
	type ScriptCallResult,
	ScriptCalls,
} from "#modules/scripts/executions/calls";
import type { StampedSandboxExecutionError } from "#modules/scripts/executions/result";
import {
	ScriptChanges,
	scriptChangesFailure,
	type ScriptChangesRejected,
} from "#modules/scripts/executions/script-changes";
import type { ScriptRunOutcome } from "#modules/scripts/history/outcome";
import { ScriptRunRepository } from "#modules/scripts/history/repository";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { DatabaseSession } from "#platform/db/session";
import type { JobContext } from "#platform/jobs/worker";
import { user } from "#schema/tables/auth";
import { pluginRevision } from "#schema/tables/core";

import { projectAutomationAfterInput } from "./input-projection";
import { automationPayloadPluginId } from "./planner-resolver";
import { toAutomationRun } from "./queued-runs";
import { isRetryableAutomationFailure } from "./retry-policy";
import { ScriptRunJob, type ScriptRunPayload } from "./run-job";
import { AutomationTriggerRepository } from "./trigger-repository";

const PreparedAutomationRun = Schema.Struct({
	lane: ExecutionLane,
	input: AutomationInput,
	scriptId: SandboxScriptId,
	subject: SandboxExecutionSubject,
});
export type PreparedAutomationAttempt = PreparedAutomationRun & {
	readonly principal: ScriptExecutionPrincipal;
};

/** The changes a succeeded after hook returned, committed with its run's outcome. */
export type AutomationRunChanges = {
	readonly changes: ChangeSet;
	readonly prepared: PreparedAutomationAttempt;
};

/** A run's settled outcome, recorded once; the row is its receipt. */
export type AutomationRunSettlement = {
	readonly runId: AutomationRunId;
	readonly outcome: ScriptRunOutcome;
	readonly status: "failed" | "succeeded";
};

/** The causation execution of everything a run commits: one per run, whatever attempt commits it. */
export const automationRunExecutionId = (runId: AutomationRunId) =>
	AutomationExecutionId.make(`automation_run_${sha256Base64Url(runId)}`);

type PreparedAutomationRun = typeof PreparedAutomationRun.Type;

class AutomationPreparationError extends Schema.TaggedError<
	AutomationPreparationError,
	{ readonly brand: unique symbol }
>()("AutomationPreparationError", {
	message: Schema.String,
	data: Schema.optional(StampedSandboxBoundaryReason),
	kind: Schema.Literals(["missing-artifact", "invalid-input", "business-failure"]),
}) {}

/** A retryable failure the job queue runs again after its backoff. */
export class ScriptRunRetry extends Schema.TaggedError<
	ScriptRunRetry,
	{ readonly brand: unique symbol }
>()("ScriptRunRetry", { message: Schema.String }) {}

const inputMismatch = () =>
	new AutomationPreparationError({
		kind: "invalid-input",
		message: "Automation input does not match the retained run",
	});

const projectionError = (run: AutomationRun, problem: string) =>
	new AutomationPreparationError({
		kind: "invalid-input",
		message: `Automation input projection for script '${run.scriptSlug}' and hook '${run.hookSlug}' ${problem}`,
	});

export const prepareAutomationInvocation = (
	run: AutomationRun,
	trigger: AutomationTrigger,
	runId: AutomationRunId,
	script: Extract<SandboxScriptManifestType, { kind: "automation" }>,
	accountUserId: null | UserId,
	hookMetadata?: JsonValue,
	hookTargets: PluginHook["targets"] = [],
) =>
	Effect.gen(function* () {
		if (!trigger.payload) {
			return yield* new AutomationPreparationError({
				kind: "missing-artifact",
				message: "Retained automation trigger payload is unavailable",
			});
		}
		if (!run.sandboxScriptId) {
			return yield* new AutomationPreparationError({
				kind: "missing-artifact",
				message: "Pinned automation script or hook declaration is unavailable",
			});
		}
		if (run.id !== runId || run.triggerId !== trigger.id) {
			return yield* inputMismatch();
		}
		if (script.automationType !== "automation") {
			return yield* projectionError(run, "has an incompatible automation declaration");
		}
		const owners = new Set(
			hookTargets.length === 0
				? [run.pluginId]
				: hookTargets.map((target) => {
						const owner = "owner" in target ? target.owner : definitionOwner(run.pluginId);
						return definitionOwnerPluginId(owner);
					}),
		);
		const payloadForOwner =
			trigger.payload.operation === "batch"
				? yield* Schema.decodeUnknownEffect(AutomationAfterPayload)({
						...trigger.payload,
						items: trigger.payload.items.filter((item) => {
							const pluginId = automationPayloadPluginId(item);
							return pluginId !== undefined && owners.has(pluginId);
						}),
					}).pipe(
						Effect.mapError(() =>
							projectionError(run, "has no retained batch evidence for its declared owners"),
						),
					)
				: trigger.payload;
		const projected = projectAutomationAfterInput(payloadForOwner, script.inputProjection);
		if (!projected) {
			return yield* projectionError(run, "does not declare the retained trigger resource");
		}
		const input = {
			automation: {
				runId: run.id,
				payload: projected,
				triggerId: trigger.id,
				hookSlug: run.hookSlug,
				causation: trigger.causation,
				occurredAt: trigger.occurredAt,
				executionUserId: run.executionUserId,
				...(hookMetadata === undefined ? {} : { hookMetadata }),
			},
		};
		return yield* Schema.decodeUnknownEffect(PreparedAutomationRun)({
			input,
			lane: "background",
			scriptId: run.sandboxScriptId,
			subject: automationRunSubject(
				{ trigger, accountUserId, runId: run.id, executionUserId: run.executionUserId },
				{
					pluginId: run.pluginId,
					pluginRevisionId: run.pluginRevisionId,
					pluginConfigRevisionId: run.pluginConfigRevisionId,
				},
			),
		}).pipe(
			Effect.mapError(() => projectionError(run, "does not produce a valid invocation schema")),
		);
	});

export class AutomationRunOperations extends Context.Service<
	AutomationRunOperations,
	{
		/** Starts the run, or answers why it does not run: already settled, or its user is disabled. */
		claim: (runId: AutomationRunId) => Effect.Effect<"running" | "settled" | "skipped", DbError>;
		/** Records a retryable failure and queues the run for the job's next attempt. */
		requeue: (runId: AutomationRunId, outcome: ScriptRunOutcome) => Effect.Effect<void, DbError>;
		finalize: (
			settlement: AutomationRunSettlement,
			changes?: AutomationRunChanges,
		) => Effect.Effect<void, DbError>;
		prepare: (
			runId: AutomationRunId,
		) => Effect.Effect<PreparedAutomationAttempt, DbError | AutomationPreparationError>;
		runSandbox: (
			input: { executionId: string } & PreparedAutomationAttempt,
		) => Effect.Effect<ScriptCallResult<ChangesOutput>>;
	}
>()("@ryot-app/kernel-backend/modules/automations/run-job-live/AutomationRunOperations") {}

const missing = () =>
	new AutomationPreparationError({
		kind: "missing-artifact",
		message: "Pinned automation script or hook declaration is unavailable",
	});

export const AutomationRunOperationsLive = Layer.effect(
	AutomationRunOperations,
	Effect.gen(function* () {
		const runs = yield* ScriptRunRepository;
		const triggers = yield* AutomationTriggerRepository;
		const scripts = yield* SandboxRepository;
		const calls = yield* ScriptCalls;
		const session = yield* DatabaseSession;
		const admission = yield* AccountAdmission.make;
		const changes = yield* ScriptChanges;
		const settle = Effect.fnUntraced(function* (settlement: AutomationRunSettlement) {
			const now = yield* DateTime.nowAsDate;
			yield* runs.record(settlement.runId, settlement.status, settlement.outcome, now);
			return "settled" as const;
		});
		// The run's row lock orders this check before any other attempt's settlement.
		const settledWithin = (runId: AutomationRunId) =>
			Effect.map(runs.lock(runId), (run) =>
				run === null || run.status === "queued" || run.status === "running"
					? null
					: ("settled" as const),
			);
		return AutomationRunOperations.of({
			runSandbox: ({ lane, input, principal, executionId }) =>
				calls.run({ lane, input, principal, executionId }, ChangesOutput),
			requeue: (runId, outcome) =>
				session.transaction(
					Effect.gen(function* () {
						if ((yield* settledWithin(runId)) === null) {
							yield* runs.record(runId, "queued", outcome, yield* DateTime.nowAsDate);
						}
					}),
				),
			claim: (runId) =>
				session.transaction(
					Effect.gen(function* () {
						const run = yield* runs.lock(runId);
						if (!run || (run.status !== "queued" && run.status !== "running")) {
							return "settled" as const;
						}
						const now = yield* DateTime.nowAsDate;
						if (run.executionUserId !== null) {
							const [executionUser] = yield* session.run((db) =>
								db
									.select({ disabledAt: user.disabledAt })
									.from(user)
									.where(eq(user.id, run.executionUserId ?? ""))
									.for("share"),
							);
							if (executionUser && executionUser.disabledAt !== null) {
								yield* runs.skip(runId, now, { code: "user-disabled" });
								return "skipped" as const;
							}
						}
						yield* runs.start(runId, now);
						return "running" as const;
					}),
				),
			finalize: (settlement, written) =>
				Effect.gen(function* () {
					const receipt = {
						record: () => settle(settlement),
						load: settledWithin(settlement.runId),
					};
					if (written === undefined) {
						yield* session.transaction(
							Effect.filterOrElse(receipt.load, (stored) => stored !== null, receipt.record),
						);
						return;
					}
					const { prepared } = written;
					const { automation } = prepared.input;
					yield* changes
						.commit({
							receipt,
							lane: prepared.lane,
							changes: written.changes,
							principal: prepared.principal,
							occurredAt: automation.occurredAt,
							executionId: automationRunExecutionId(settlement.runId),
							...("population" in automation.payload && automation.payload.population !== undefined
								? { population: automation.payload.population }
								: {}),
						})
						.pipe(
							Effect.catchTag("ScriptChangesRejected", (error) =>
								session.transaction(
									Effect.filterOrElse(
										receipt.load,
										(stored) => stored !== null,
										() => settle(rejectedChangesSettlement(settlement, error)),
									),
								),
							),
						);
				}),
			prepare: (runId) =>
				session.transaction(
					Effect.gen(function* () {
						const found = yield* runs.findById(runId);
						const initial = found === null ? null : yield* toAutomationRun(found);
						if (!initial) {
							return yield* missing();
						}
						const accountUserId =
							initial.executionUserId === null
								? null
								: yield* admission.currentAccount(initial.executionUserId);
						const current = yield* runs.findById(runId);
						const run = current === null ? null : yield* toAutomationRun(current);
						if (!run?.sandboxScriptId) {
							return yield* missing();
						}
						const trigger = yield* triggers.findById(run.triggerId);
						if (!trigger?.payload) {
							return yield* new AutomationPreparationError({
								kind: "missing-artifact",
								message: "Retained automation trigger payload is unavailable",
							});
						}
						const subject = automationRunSubject(
							{ trigger, accountUserId, runId: run.id, executionUserId: run.executionUserId },
							run.pluginId === null
								? { pluginId: null, pluginRevisionId: null, pluginConfigRevisionId: null }
								: {
										pluginId: run.pluginId,
										pluginRevisionId: run.pluginRevisionId,
										pluginConfigRevisionId: run.pluginConfigRevisionId,
									},
						);
						const pin = yield* scripts
							.pinnedPrincipal(
								run.sandboxScriptId,
								subject,
								run.pluginId === null
									? {}
									: {
											expectedRevision: {
												id: run.pluginId,
												revisionId: run.pluginRevisionId,
												configRevisionId: run.pluginConfigRevisionId,
											},
										},
							)
							.pipe(
								Effect.catchTag(
									"SandboxRunError",
									(error) =>
										new AutomationPreparationError({
											message: error.message,
											kind: error.data ? "business-failure" : "missing-artifact",
											...(error.data === undefined ? {} : { data: error.data }),
										}),
								),
							);
						if (
							!pin ||
							pin.contentHash !== run.scriptContentHash ||
							pin.scriptSlug !== run.scriptSlug ||
							pin.metadata.kind !== "automation" ||
							(run.pluginId === null && pin.pluginRevision !== null)
						) {
							return yield* missing();
						}
						const script = yield* Schema.decodeUnknownEffect(SandboxScriptManifest)(
							pin.metadata,
						).pipe(
							Effect.mapError(() => projectionError(run, "has an invalid script declaration")),
						);
						if (script.kind !== "automation") {
							return yield* projectionError(run, "has a non-automation script declaration");
						}
						let hookMetadata: JsonValue | undefined;
						let hookTargets: PluginHook["targets"] = [];
						if (run.pluginId !== null) {
							const [revision] = yield* session.run((database) =>
								database
									.select({ hooks: pluginRevision.hooks, scripts: pluginRevision.scripts })
									.from(pluginRevision)
									.where(eq(pluginRevision.id, run.pluginRevisionId)),
							);
							const hook = revision?.hooks.find((candidate) => candidate.slug === run.hookSlug);
							const declaration = revision?.scripts.find(
								(candidate) => candidate.slug === run.scriptSlug,
							);
							if (!hook || hook.scriptSlug !== run.scriptSlug || hook.stage !== "after") {
								return yield* missing();
							}
							if (!declaration) {
								return yield* missing();
							}
							const { entry: _entry, ...declaredMetadata } = declaration;
							if (!jsonValueEquals(declaredMetadata, pin.metadata)) {
								return yield* projectionError(
									run,
									"does not match the exact pinned script declaration",
								);
							}
							hookMetadata = hook.metadata;
							hookTargets = hook.targets;
						}
						const prepared = yield* prepareAutomationInvocation(
							run,
							trigger,
							runId,
							script,
							accountUserId,
							hookMetadata,
							hookTargets,
						);
						return { ...prepared, principal: pin };
					}),
				),
		});
	}),
);

const AUTOMATION_FAILURE_KINDS: Record<SandboxFailureKind, AutomationFailureKind> = {
	timeout: "sandbox-timeout",
	"invalid-input": "invalid-input",
	"invalid-output": "invalid-output",
	"script-failure": "business-failure",
	"missing-artifact": "missing-artifact",
	infrastructure: "sandbox-infrastructure",
	"resource-unavailable": "resource-unavailable",
	"external-uncertain": "external-uncertain-outcome",
};

export const classifyAutomationSandboxError = (
	error: StampedSandboxExecutionError,
): AutomationFailureKind => AUTOMATION_FAILURE_KINDS[error.kind];

const rejectedChangesSettlement = (
	settlement: AutomationRunSettlement,
	error: ScriptChangesRejected,
): AutomationRunSettlement => {
	const failure = scriptChangesFailure(error);
	return {
		status: "failed",
		runId: settlement.runId,
		outcome: {
			...settlement.outcome,
			failureKind: AUTOMATION_FAILURE_KINDS[failure.kind],
			error: { code: failure.code, message: failure.message },
		},
	};
};

const preparationOutcome = (error: AutomationPreparationError): ScriptRunOutcome => ({
	logs: [],
	timing: null,
	output: null,
	failureKind: error.kind,
	error: { message: error.message, code: error.data?.code ?? error.kind },
});

const sandboxOutcome = (result: ScriptCallResult<ChangesOutput>): ScriptRunOutcome => {
	const common = {
		timing: result.timing ?? null,
		output: Schema.is(JsonValue)(result.value) ? result.value : null,
		logs: result.logs.map((message) => ({ message, level: "info" as const })),
	};
	if (result.error === null) {
		return { ...common, error: null, failureKind: null };
	}
	const failureKind = classifyAutomationSandboxError(result.error);
	return {
		...common,
		failureKind,
		error: { message: result.error.message, code: result.error.data?.code ?? failureKind },
	};
};

/**
 * Runs one attempt of an after-hook run. A retryable failure on an attempt the job may repeat queues the run
 * again and fails the job, which retries it after its backoff; any other outcome settles the run, and its
 * changes commit at most once, against the settled row.
 */
export const runScriptRunJob = Effect.fn("ScriptRunJob")(function* (
	payload: ScriptRunPayload,
	job: JobContext,
) {
	const operations = yield* AutomationRunOperations;
	const claimed = yield* operations.claim(payload.runId);
	if (claimed !== "running") {
		return claimed;
	}
	const prepared = yield* operations
		.prepare(payload.runId)
		.pipe(Effect.catchTag("AutomationPreparationError", (error) => Effect.succeed(error)));
	if (prepared instanceof AutomationPreparationError) {
		return yield* operations.finalize({
			status: "failed",
			runId: payload.runId,
			outcome: preparationOutcome(prepared),
		});
	}
	const result = yield* operations.runSandbox({
		...prepared,
		executionId: `${automationRunExecutionId(payload.runId)}-attempt-${job.attempt}`,
	});
	const outcome = sandboxOutcome(result);
	if (result.error !== null) {
		if (
			outcome.failureKind !== null &&
			isRetryableAutomationFailure(outcome.failureKind, payload.externalIdempotency) &&
			!job.final
		) {
			yield* operations.requeue(payload.runId, outcome);
			return yield* new ScriptRunRetry({ message: result.error.message });
		}
		return yield* operations.finalize({ outcome, status: "failed", runId: payload.runId });
	}
	return yield* operations.finalize(
		{ outcome, status: "succeeded", runId: payload.runId },
		result.output.changes === undefined ? undefined : { prepared, changes: result.output.changes },
	);
});

export const ScriptRunJobLive = registerSandboxJobHandler(ScriptRunJob, runScriptRunJob);
