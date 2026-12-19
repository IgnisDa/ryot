import { LifecycleCommand } from "@ryot-io/contract/modules/automations/lifecycle";
import { ImportRunId, UserId } from "@ryot-io/contract/schema/brands";
import { Schema } from "effect";

export const ImportRunJobData = Schema.Struct({
	userId: UserId,
	runId: ImportRunId,
	command: LifecycleCommand,
});

export type ImportRunJobData = typeof ImportRunJobData.Type;
