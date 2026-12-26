import type { ImportRunId } from "@ryot-io/contract/schema/brands";
import { UserId } from "@ryot-io/contract/schema/brands";
import { eq } from "drizzle-orm";
import { Effect } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { importRun } from "#schema/tables/imports";

export const makeOperationalGateRepository = Effect.gen(function* () {
	const database = yield* DatabaseSession;
	const runningScope = Effect.fn("OperationalGateRepository.runningScope")(function* (
		runId: ImportRunId,
	) {
		const [run] = yield* database.run((db) =>
			db.select().from(importRun).where(eq(importRun.id, runId)).limit(1),
		);
		if (
			run?.status !== "running" ||
			run.inputSummary["kind"] !== "workflow-load-operational-gate"
		) {
			return null;
		}
		const userId = UserId.make(run.userId);
		return { runId, userId, accountUserId: userId };
	});
	return { runningScope };
});
