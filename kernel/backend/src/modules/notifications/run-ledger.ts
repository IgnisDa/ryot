import type { NotificationDeliveryReason } from "@ryot-io/contract/modules/notifications/delivery";
import { Context, Effect, Layer } from "effect";

import { NotificationDeliveryRepository } from "./delivery-repository";

export class NotificationRunLedger extends Context.Service<NotificationRunLedger>()(
	"@ryot-io/kernel-backend/modules/notifications/run-ledger/NotificationRunLedger",
	{
		make: Effect.gen(function* () {
			const repository = yield* NotificationDeliveryRepository;
			const revoke = Effect.fn("NotificationRunLedger.revoke")(function* (
				notificationId: string,
				now: Date,
				eraseContent: boolean,
			) {
				const row = yield* repository.lock(notificationId);
				if (!row) {
					return false;
				}
				const attempts = yield* repository.deliveries(row.id);
				const sendStarted = attempts.some((attempt) => attempt.attemptId !== null);
				yield* repository.skipQueued(row.id, now);
				yield* repository.settle(row.id, now);
				if (eraseContent) {
					yield* repository.eraseContent(row.id);
				}
				return sendStarted;
			});
			const settle = Effect.fn("NotificationRunLedger.settle")(function* (
				notificationId: string,
				now: Date,
			) {
				yield* repository.settle(notificationId, now);
				const row = yield* repository.find(notificationId);
				if (row?.state !== "settled" || row.outcome === null) {
					return { kind: "pending" as const };
				}
				let reason: null | NotificationDeliveryReason = null;
				if (row.outcome === "not-sent") {
					reason =
						row.reason ??
						(yield* repository.deliveries(row.id)).find((delivery) => delivery.reason !== null)
							?.reason ??
						null;
				}
				return { reason, outcome: row.outcome, kind: "settled" as const };
			});
			return { revoke, settle };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(NotificationDeliveryRepository.layer),
	);
}
