import { AutomationRun, type ScriptRun } from "@ryot-io/contract/modules/automations/lifecycle";
import { decodeStoredSchema } from "@ryot-io/contract/schema/core";
import { Effect } from "effect";

import { ScriptRunRepository } from "#modules/scripts/history/repository";

/** An after-hook script run read as the automation run it records. */
export const toAutomationRun = (run: ScriptRun) =>
	decodeStoredSchema(
		{
			id: run.id,
			status: run.status,
			hookName: run.hookName,
			hookSlug: run.hookSlug,
			pluginId: run.pluginId,
			queuedAt: run.queuedAt,
			startedAt: run.startedAt,
			triggerId: run.triggerId,
			finishedAt: run.finishedAt,
			scriptSlug: run.scriptSlug,
			skipReason: run.skipReason,
			targetOwners: run.targetOwners,
			sandboxScriptId: run.sandboxScriptId,
			executionUserId: run.executionUserId,
			pluginRevisionId: run.pluginRevisionId,
			artifactsExpireAt: run.artifactsExpireAt,
			scriptContentHash: run.scriptContentHash,
			pluginConfigRevisionId: run.pluginConfigRevisionId,
		},
		AutomationRun,
		`Invalid automation run ${run.id}`,
	);

/**
 * Records a trigger's planned runs as queued after-hook script runs. A run already recorded under an ID
 * must match the planned one.
 */
export const recordQueuedRuns = Effect.fn("recordQueuedRuns")(function* (
	runs: ReadonlyArray<AutomationRun>,
) {
	if (
		runs.some(
			(run) =>
				run.status !== "queued" ||
				run.startedAt !== null ||
				run.finishedAt !== null ||
				run.skipReason !== null,
		)
	) {
		return yield* Effect.die("New automation runs must be queued with no execution state");
	}
	const recorded = yield* (yield* ScriptRunRepository).insertQueued(
		runs.map((run) => ({
			id: run.id,
			hookName: run.hookName,
			hookSlug: run.hookSlug,
			pluginId: run.pluginId,
			queuedAt: run.queuedAt,
			triggerId: run.triggerId,
			scriptSlug: run.scriptSlug,
			kind: "after-hook" as const,
			targetOwners: run.targetOwners,
			executionUserId: run.executionUserId,
			sandboxScriptId: run.sandboxScriptId,
			pluginRevisionId: run.pluginRevisionId,
			artifactsExpireAt: run.artifactsExpireAt,
			scriptContentHash: run.scriptContentHash,
			pluginConfigRevisionId: run.pluginConfigRevisionId,
		})),
	);
	return yield* Effect.forEach(recorded, toAutomationRun);
});
