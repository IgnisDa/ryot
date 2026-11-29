import type { NotificationDeliveryReason } from "@ryot-app/contract/modules/notifications/delivery";
import { Context, Effect, Layer } from "effect";

import { NotificationDeliveryRepository } from "./delivery-repository";
import { summarizeNotification } from "./ledger";

export class NotificationRunLedger extends Context.Service<NotificationRunLedger>()(
	"@ryot-app/kernel-backend/modules/notifications/run-ledger/NotificationRunLedger",
	{
		make: Effect.gen(function* () {
			const repository = yield* NotificationDeliveryRepository;
			const revoke = Effect.fn("NotificationRunLedger.revoke")(function* (
				runId: string,
				now: Date,
				eraseContent: boolean,
			) {
				let sendStarted = false;
				for (const row of yield* repository.listForRun(runId)) {
					yield* repository.lock(row.id);
					const attempts = yield* repository.deliveries(row.id);
					sendStarted ||= attempts.some((attempt) => attempt.attemptId !== null);
					yield* repository.skipQueued(row.id, now);
					yield* repository.settle(row.id, now);
					if (eraseContent) {
						yield* repository.eraseContent(row.id);
					}
				}
				return sendStarted;
			});
			const settle = Effect.fn("NotificationRunLedger.settle")(function* (
				runId: string,
				now: Date,
			) {
				const admitted = yield* repository.listForRun(runId);
				if (admitted.length === 0) {
					return { kind: "none" as const };
				}
				for (const notification of admitted) {
					yield* repository.settle(notification.id, now);
				}
				const current = yield* repository.listForRun(runId);
				if (current.some((notification) => notification.state !== "settled")) {
					return { kind: "pending" as const };
				}
				const outcome = summarizeNotification(
					current.flatMap((notification) =>
						notification.outcome === "partial"
							? ["accepted" as const, "failed" as const]
							: [
									notification.outcome === "not-sent" || notification.outcome === null
										? ("skipped" as const)
										: notification.outcome,
								],
					),
				);
				let reason: null | NotificationDeliveryReason = null;
				if (outcome === "not-sent") {
					for (const notification of current) {
						reason ??= notification.reason;
						reason ??=
							(yield* repository.deliveries(notification.id)).find(
								(delivery) => delivery.reason !== null,
							)?.reason ?? null;
					}
				}
				return { reason, outcome, kind: "settled" as const };
			});
			return { revoke, settle };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(NotificationDeliveryRepository.layer),
	);
}
