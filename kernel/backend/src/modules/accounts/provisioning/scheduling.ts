import { UserId } from "@ryot-io/contract/schema/brands";
import { Context, Effect, Layer } from "effect";

import { unexpected } from "#lib/domain/logged-rejection";
import { makeAccountAdmission } from "#modules/mutations/account-admission";
import { JobQueue } from "#platform/jobs/queue";

import { UserBootstrap } from "./bootstrap";
import { UserBootstrapJob } from "./job";

export class UserBootstrapScheduling extends Context.Service<UserBootstrapScheduling>()(
	"@ryot-io/kernel-backend/modules/accounts/provisioning/scheduling/UserBootstrapScheduling",
	{
		make: Effect.gen(function* () {
			const bootstrap = yield* UserBootstrap;
			const jobs = yield* JobQueue;
			const admission = yield* makeAccountAdmission;
			const schedule = Effect.fn("UserBootstrapScheduling.schedule")(function* (userId: UserId) {
				const accountUserId = yield* admission.currentAccount(userId);
				yield* jobs.enqueue(UserBootstrapJob, { userId, accountUserId }, { userId, key: userId });
			}, Effect.mapError(unexpected));
			const reconcile = Effect.fn("UserBootstrapScheduling.reconcile")(function* (limit: number) {
				const incomplete = yield* bootstrap.listIncomplete(limit);
				yield* Effect.forEach(
					incomplete,
					({ id }) =>
						schedule(UserId.make(id)).pipe(
							Effect.catchCause((cause) =>
								Effect.logError("user bootstrap recovery scheduling failed", cause).pipe(
									Effect.annotateLogs({ userId: id }),
								),
							),
						),
					{ discard: true },
				);
			});
			return { schedule, reconcile };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
