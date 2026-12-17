import { setTimeout as wait } from "node:timers/promises";
import { and, eq, isNull } from "drizzle-orm";
import {
	billingEvent,
	customerPurchases,
	customers,
} from "~/drizzle/schema.server";
import { processPaymentEvent } from "./billing.server";
import { getDb } from "./config.server";

async function reconcileSubscriptions() {
	const pending = await getDb().query.billingEvent.findMany({
		where: isNull(billingEvent.completedOn),
		columns: { pending: true },
	});
	for (const { pending: event } of pending) {
		if (!event) continue;
		try {
			await processPaymentEvent(event);
		} catch (error) {
			console.error("Pending payment retry failed", event.id, error);
		}
		await wait(500);
	}
	const purchases = await getDb()
		.select({
			id: customerPurchases.id,
			orderId: customerPurchases.providerOrderId,
			customerId: customers.id,
			updated: customerPurchases.updatedOn,
			provider: customerPurchases.paymentProvider,
			subscriptionId: customerPurchases.providerSubscriptionId,
			paddleCustomerId: customers.paddleCustomerId,
			polarCustomerId: customers.polarCustomerId,
		})
		.from(customerPurchases)
		.innerJoin(customers, eq(customers.id, customerPurchases.customerId))
		.where(
			and(
				isNull(customerPurchases.cancelledOn),
				eq(customerPurchases.isGrant, false),
			),
		);
	const unlinked = purchases.filter(
		(row) => !row.subscriptionId && !row.orderId,
	);
	if (unlinked.length) {
		console.warn("Open purchases need provider references", {
			purchases: unlinked.map((row) => row.id),
		});
	}
	for (const row of purchases) {
		const { provider, subscriptionId } = row;
		if (!subscriptionId) continue;
		const providerCustomerId =
			provider === "paddle" ? row.paddleCustomerId : row.polarCustomerId;
		if (!provider || !providerCustomerId) {
			console.error("Subscription has no provider or owner", row.id);
			continue;
		}
		try {
			await processPaymentEvent({
				provider,
				subscriptionId,
				providerCustomerId,
				websiteCustomerId: row.customerId,
				id: `sync:${row.id}:${row.updated.getTime()}`,
			});
		} catch (error) {
			console.error("Subscription reconciliation failed", row.id, error);
		}
		await wait(500);
	}
}

export async function startReconciliation() {
	try {
		await reconcileSubscriptions();
	} catch (error) {
		console.error("Subscription reconciliation failed", error);
	}
	setTimeout(startReconciliation, 6 * 60 * 60 * 1000).unref();
}
