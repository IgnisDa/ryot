import type { PluginDiagnostic } from "@ryot-io/contract/modules/plugins/schemas";
import { Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { registerJobHandler } from "#platform/jobs/worker";

import { PluginDraftBuildJob } from "./build-queue";
import { PluginDraftRepository } from "./repository";
import { PluginDraftService } from "./service";

/**
 * Builds the draft revision, skipping a draft that has since moved on or been discarded. A refusal
 * another attempt would repeat is recorded as the draft's failed build; only unavailable hosts retry.
 */
export const runPluginDraftBuild = Effect.fn("runPluginDraftBuild")(function* (
	payload: typeof PluginDraftBuildJob.payload.Type,
) {
	const workspaces = yield* PluginDraftService;
	const repository = yield* PluginDraftRepository;
	const session = yield* DatabaseSession;
	const { pluginId, draftRevision } = payload;
	const recordFailure = (diagnostics: ReadonlyArray<PluginDiagnostic>) =>
		session.transaction(
			repository.recordBuild({ pluginId, draftRevision, build: { diagnostics, status: "failed" } }),
		);
	yield* workspaces
		.build(payload.userId, { pluginId, draftRevision })
		.pipe(
			Effect.asVoid,
			Effect.catchTags({
				PluginNotFoundError: () => Effect.void,
				EntitlementRequired: () => recordFailure([]),
				PluginConflictError: (error) =>
					error.reason.code === "draft-revision-stale" ? Effect.void : recordFailure([]),
				PluginRequestError: (error) =>
					error.reason.code === "build-unavailable" || error.reason.code === "upload-unavailable"
						? Effect.fail(error)
						: recordFailure("diagnostics" in error.reason ? error.reason.diagnostics : []),
			}),
		);
});

export const PluginDraftBuildJobLive = registerJobHandler(
	PluginDraftBuildJob,
	runPluginDraftBuild,
).pipe(Layer.provide(PluginDraftRepository.layer));
