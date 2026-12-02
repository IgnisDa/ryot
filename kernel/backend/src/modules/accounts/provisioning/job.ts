import { UserId } from "@ryot-app/contract/schema/brands";
import { Effect, Schema } from "effect";

import { LifecycleWriteGuard } from "#modules/accounts/auth/lifecycle-write-guard";
import { registerSandboxJobHandler } from "#modules/scripts/executions/calls";
import { makeJobKind } from "#platform/jobs/queue";
import type { JobContext } from "#platform/jobs/worker";

import { UserBootstrap } from "./bootstrap";

const UserBootstrapPayload = Schema.Struct({ userId: UserId, accountUserId: UserId });
type UserBootstrapPayload = typeof UserBootstrapPayload.Type;

export const UserBootstrapJob = makeJobKind("user-bootstrap", {
	maxAttempts: 10,
	payload: UserBootstrapPayload,
});

export const bootstrapUser = Effect.fn("bootstrapUser")(function* (
	userId: UserId,
	accountUserId: UserId,
) {
	yield* (yield* UserBootstrap).perform(userId, accountUserId);
});

export const runUserBootstrapJob = Effect.fn("UserBootstrapJob")(function* (
	payload: UserBootstrapPayload,
	job: JobContext,
) {
	yield* Effect.annotateCurrentSpan({ jobId: job.id, userId: payload.userId });
	const lifecycle = yield* LifecycleWriteGuard;
	if (yield* lifecycle.isActive(payload.userId)) {
		return;
	}
	yield* bootstrapUser(payload.userId, payload.accountUserId);
});

export const UserBootstrapJobLive = registerSandboxJobHandler(
	UserBootstrapJob,
	runUserBootstrapJob,
);
