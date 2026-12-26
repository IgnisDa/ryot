import { unknownToMessage } from "@ryot-io/contract/errors";
import type { PluginCron } from "@ryot-io/contract/modules/plugins/manifest/scripts";
import {
	type SandboxExecutionSubject,
	sandboxSubjectUserId,
} from "@ryot-io/contract/modules/scripts/schemas";
import type { PluginId } from "@ryot-io/contract/schema/brands";
import { Cause, Clock, Context, Cron, Duration, Effect, Layer, Result } from "effect";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { makeAccountAdmission } from "#modules/mutations/account-admission";
import { dispatchAdmittedWorkflow } from "#modules/mutations/workflow-dispatch";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import { ScriptExecutionWorkflow } from "#modules/scripts/executions/workflow";
import { AppConfig } from "#platform/config/service";
import { WorkflowEngineStore } from "#platform/workflow/engine-store";
import { WorkflowExecutionExpired } from "#platform/workflow/identity";

type DueDispatch = readonly [PluginCronTarget, string];

type PluginCronTarget = {
	readonly cronSlug: string;
	readonly pluginId: string;
	readonly installationId: null | string;
};

const MINUTE_MS = Duration.toMillis(Duration.minutes(1));

const PLUGIN_CRON_DISPATCH_CONCURRENCY = 8;

export const pluginCronExecutionId = (
	pluginId: string,
	cronSlug: string,
	scheduledAt: number | string,
) => `plugin-cron-${pluginId.length}-${pluginId}-${cronSlug.length}-${cronSlug}-${scheduledAt}`;

export const privatePluginCronExecutionId = (
	installationId: string,
	cronSlug: string,
	scheduledAt: number | string,
) =>
	`private-plugin-cron-${installationId.length}-${installationId}-${cronSlug.length}-${cronSlug}-${scheduledAt}`;

export class PluginCronService extends Context.Service<PluginCronService>()(
	"@ryot-io/kernel-backend/modules/scheduler/plugin-cron/PluginCronService",
	{
		make: Effect.gen(function* () {
			const config = yield* AppConfig;
			const engine = yield* WorkflowEngine;
			const runtime = yield* PluginRuntimeResolver;
			const admission = yield* makeAccountAdmission;

			const resolveTarget = Effect.fn("PluginCronService.resolveTarget")(function* (
				entry: PluginCronTarget,
			) {
				if (entry.installationId === null) {
					const system = yield* runtime.resolveActivePluginCron({
						cronSlug: entry.cronSlug,
						pluginId: entry.pluginId,
					});
					return (
						system && { ...system, subject: { type: "system" } satisfies SandboxExecutionSubject }
					);
				}
				const owned = yield* runtime.resolvePrivatePluginCron({
					cronSlug: entry.cronSlug,
					installationId: entry.installationId,
				});
				return (
					owned && {
						...owned,
						subject: {
							type: "user",
							userId: yield* admission.currentAccount(owned.userId),
						} satisfies SandboxExecutionSubject,
					}
				);
			});

			const dispatch = Effect.fn("PluginCronService.dispatch")(function* (
				entry: PluginCronTarget,
				executionId: string,
			) {
				const resolved = yield* resolveTarget(entry);
				if (!resolved) {
					yield* Effect.logError("plugin cron target unavailable").pipe(
						Effect.annotateLogs({
							executionId,
							cronSlug: entry.cronSlug,
							pluginId: entry.pluginId,
						}),
					);
					return { status: "notFound" as const };
				}
				const execution = yield* Effect.exit(
					dispatchAdmittedWorkflow(
						engine,
						ScriptExecutionWorkflow,
						sandboxSubjectUserId(resolved.subject),
						{
							executionId,
							payload: {
								input: {},
								executionId,
								lane: "background",
								resolutionMode: "exact",
								subject: resolved.subject,
								scriptId: resolved.script.id,
							},
						},
					),
				);
				const result =
					execution._tag === "Success"
						? execution.value
						: {
								logs: [],
								value: null,
								status: "completed" as const,
								error: {
									phase: "execute" as const,
									message: unknownToMessage(Cause.squash(execution.cause)),
								},
							};
				return {
					result,
					cron: resolved.cron,
					status: execution._tag === "Failure" ? ("failed" as const) : ("executed" as const),
					// An expired execution completed long ago; dispatching its slot again changes nothing.
					expired:
						execution._tag === "Failure" &&
						Cause.squash(execution.cause) instanceof WorkflowExecutionExpired,
				};
			});

			const dispatchAll = (entries: ReadonlyArray<DueDispatch>) =>
				Effect.forEach(
					entries,
					([entry, executionId]) =>
						dispatch(entry, executionId).pipe(
							Effect.tap((result) =>
								result.status === "failed" && !result.expired
									? Effect.logError("plugin cron execution failed").pipe(
											Effect.annotateLogs({
												executionId,
												cronSlug: entry.cronSlug,
												pluginId: entry.pluginId,
											}),
										)
									: Effect.void,
							),
							Effect.catchCause((cause) =>
								Effect.logError("plugin cron dispatch failed", cause).pipe(
									Effect.annotateLogs({
										executionId,
										cronSlug: entry.cronSlug,
										pluginId: entry.pluginId,
									}),
								),
							),
						),
					{ discard: true, concurrency: PLUGIN_CRON_DISPATCH_CONCURRENCY },
				);

			const slotDispatches = Effect.fnUntraced(function* (
				slotOf: (schedule: Cron.Cron) => null | number,
			) {
				const slotFor = Effect.fnUntraced(function* (entry: {
					readonly cron: PluginCron;
					readonly packageId: string;
				}) {
					const schedule =
						"cron" in entry.cron.schedule
							? entry.cron.schedule.cron
							: config.scheduler.infrequentCronJobsSchedule;
					const parsed = Cron.parse(schedule, config.timezone);
					if (Result.isFailure(parsed)) {
						yield* Effect.logWarning("plugin cron schedule invalid").pipe(
							Effect.annotateLogs({
								schedule,
								cronSlug: entry.cron.slug,
								packageId: entry.packageId,
							}),
						);
						return null;
					}
					return slotOf(parsed.success);
				});
				const dispatchesOf = <
					Entry extends { readonly cron: PluginCron; readonly packageId: string },
				>(
					entries: ReadonlyArray<Entry>,
					target: (entry: Entry) => PluginCronTarget,
					executionId: (entry: Entry, slot: number) => string,
				) =>
					Effect.forEach(
						entries,
						Effect.fnUntraced(function* (entry) {
							const slot = yield* slotFor(entry);
							return slot === null
								? []
								: [[target(entry), executionId(entry, slot)] as DueDispatch];
						}),
					).pipe(Effect.map((dispatches) => dispatches.flat()));
				const system = yield* dispatchesOf(
					yield* runtime.listSystemCronSchedules(),
					(entry) => ({
						installationId: null,
						pluginId: entry.pluginId,
						cronSlug: entry.cron.slug,
					}),
					(entry, slot) => pluginCronExecutionId(entry.pluginId, entry.cron.slug, slot),
				);
				const owned = yield* dispatchesOf(
					yield* runtime.listPrivateCronSchedules(),
					(entry) => ({
						pluginId: entry.pluginId,
						cronSlug: entry.cron.slug,
						installationId: entry.installationId,
					}),
					(entry, slot) =>
						privatePluginCronExecutionId(entry.installationId, entry.cron.slug, slot),
				);
				return [...system, ...owned];
			});

			const dispatchDue = Effect.fn("PluginCronService.dispatchDue")(function* (
				scheduledAt: number,
			) {
				yield* dispatchAll(
					yield* slotDispatches((schedule) =>
						Cron.next(schedule, scheduledAt - MINUTE_MS).getTime() === scheduledAt
							? scheduledAt
							: null,
					),
				);
			});

			const dispatchMissed = Effect.fn("PluginCronService.dispatchMissed")(function* (
				now: number,
				settledExecutionIds: WorkflowEngineStore["Service"]["settledExecutionIds"],
			) {
				const entries = yield* slotDispatches((schedule) => Cron.prev(schedule, now).getTime());
				if (!entries.length) {
					return;
				}
				const settled = yield* settledExecutionIds(
					ScriptExecutionWorkflow._tag,
					entries.map(([, id]) => id),
				);
				yield* dispatchAll(entries.filter(([, id]) => !settled.has(id)));
			});

			const trigger = Effect.fn("PluginCronService.trigger")(function* (
				pluginId: PluginId,
				cronSlug: string,
				parentExecutionId: string,
			) {
				const executionId = pluginCronExecutionId(pluginId, cronSlug, parentExecutionId);
				const dispatched = yield* dispatch(
					{ cronSlug, pluginId, installationId: null },
					executionId,
				);
				return dispatched.status === "notFound"
					? { cronSlug, pluginId, status: "notFound" as const }
					: {
							cronSlug,
							pluginId,
							executionId,
							result: dispatched.result,
							status: dispatched.status,
						};
			});

			return { trigger, dispatchDue, dispatchMissed };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}

export const PluginCronSchedulerLive = Layer.effectDiscard(
	Effect.gen(function* () {
		const config = yield* AppConfig;
		if (config.scheduler.disableDispatchers) {
			yield* Effect.logInfo("plugin cron scheduler disabled");
			return;
		}

		const crons = yield* PluginCronService;
		const store = yield* WorkflowEngineStore;
		yield* crons.dispatchMissed(yield* Clock.currentTimeMillis, store.settledExecutionIds).pipe(
			Effect.catchCauseIf(
				(cause) => !Cause.hasInterruptsOnly(cause),
				(cause) => Effect.logError("missed plugin cron dispatch failed", cause),
			),
			Effect.forkScoped,
		);
		const tick = Effect.gen(function* () {
			const nowMs = yield* Clock.currentTimeMillis;
			const scheduledAt = (Math.floor(nowMs / MINUTE_MS) + 1) * MINUTE_MS;
			yield* Effect.sleep(Duration.millis(scheduledAt - nowMs));
			yield* crons.dispatchDue(scheduledAt).pipe(
				Effect.catchCauseIf(
					(cause) => !Cause.hasInterruptsOnly(cause),
					(cause) => Effect.logError("plugin cron dispatch failed", cause),
				),
			);
		});
		yield* tick.pipe(Effect.forever, Effect.forkScoped);
	}),
);
