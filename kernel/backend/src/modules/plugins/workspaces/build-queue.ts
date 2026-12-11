import { UserId } from "@ryot-io/contract/schema/brands";
import { Schema } from "effect";

import { makeJobKind } from "#platform/jobs/queue";

/** Builds a draft revision a backup restored, after the restore commits. */
export const PluginWorkspaceBuildJob = makeJobKind("plugin-workspace-build", {
	payload: Schema.Struct({ userId: UserId, pluginId: Schema.String, draftRevision: Schema.Int }),
});
