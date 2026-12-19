import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { Effect, Schedule } from "effect";

import { billingEvent, customer, customerPurchase } from "~/drizzle/schema.server";
import { getDb } from "~/server/config.server";
import { fromPromise } from "~/server/effect.server";

import { processPaymentEvent } from "./events.server";

const reconcileSubscriptions = Effect.fn(function* () {
	const pending = yield* fromPromise(() =>
		getDb()
			.select({ event: billingEvent.pending })
			.from(billingEvent)
			.where(isNull(billingEvent.completedOn)),
	);
	for (const { event } of pending) {
		if (event) {
			yield* processPaymentEvent(event).pipe(
				Effect.catchCause((cause) =>
					Effect.logError("Pending payment retry failed", { cause, id: event.id }),
				),
			);
		}
	}
	const rows = getDb()
		.select({
			id: customerPurchase.id,
			customerId: customer.id,
			updated: customerPurchase.updatedOn,
			polarCustomerId: customer.polarCustomerId,
			provider: customerPurchase.paymentProvider,
			paddleCustomerId: customer.paddleCustomerId,
			subscriptionId: customerPurchase.providerSubscriptionId,
		})
		.from(customerPurchase)
		.innerJoin(customer, eq(customer.id, customerPurchase.customerId))
		.where(
			and(isNull(customerPurchase.cancelledOn), isNotNull(customerPurchase.providerSubscriptionId)),
		);
	const purchases = yield* fromPromise(() => rows);
	for (const row of purchases) {
		const { provider, subscriptionId } = row;
		const providerCustomerId = provider === "paddle" ? row.paddleCustomerId : row.polarCustomerId;
		if (!subscriptionId || !provider || !providerCustomerId) {
			yield* Effect.logError("Subscription has no provider or owner", { purchase: row.id });
			continue;
		}
		yield* processPaymentEvent({
			provider,
			subscriptionId,
			providerCustomerId,
			websiteCustomerId: row.customerId,
			id: `sync:${row.id}:${row.updated.getTime()}`,
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.logError("Could not reconcile subscription", { cause, purchase: row.id }),
			),
		);
		yield* Effect.sleep("500 millis");
	}
});

export const startReconciliation = reconcileSubscriptions().pipe(
	Effect.catchCause((cause) => Effect.logError("Subscription reconciliation failed", { cause })),
	Effect.repeat(Schedule.spaced("6 hours")),
	Effect.forkDetach,
);
