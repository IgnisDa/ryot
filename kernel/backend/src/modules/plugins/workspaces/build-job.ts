import type { PluginDiagnostic } from "@ryot-io/contract/modules/plugins/schemas";
import { Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { registerJobHandler } from "#platform/jobs/worker";

import { PluginWorkspaceBuildJob } from "./build-queue";
import { PluginWorkspaceRepository } from "./repository";
import { PluginWorkspaceService } from "./service";

/**
 * Builds the draft revision, skipping a draft that has since moved on or been discarded. A refusal
 * another attempt would repeat is recorded as the draft's failed build; only unavailable hosts retry.
 */
export const runPluginWorkspaceBuild = Effect.fn("runPluginWorkspaceBuild")(function* (
	payload: typeof PluginWorkspaceBuildJob.payload.Type,
) {
	const workspaces = yield* PluginWorkspaceService;
	const repository = yield* PluginWorkspaceRepository;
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

export const PluginWorkspaceBuildJobLive = registerJobHandler(
	PluginWorkspaceBuildJob,
	runPluginWorkspaceBuild,
).pipe(Layer.provide(PluginWorkspaceRepository.layer));
