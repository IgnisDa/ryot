import { webhooks } from "@polar-sh/sdk/2026-04";
import { data } from "react-router";
import { processPaymentEvent } from "~/lib/billing.server";
import { getPolarWebhookSecret } from "~/lib/config.server";
import type { Route } from "./+types/polar-webhook";

type PolarWebhookEvent = Awaited<ReturnType<typeof webhooks.validateEvent>>;

export const action = async ({ request }: Route.ActionArgs) => {
	const body = await request.text();
	const headers: Record<string, string> = {};
	const webhookSecret = getPolarWebhookSecret();
	request.headers.forEach((value, key) => {
		headers[key] = value;
	});

	let event: PolarWebhookEvent;
	try {
		event = await webhooks.validateEvent(body, headers, webhookSecret);
	} catch (error) {
		console.error("Polar webhook validation failed:", error);
		const isInvalidSignature =
			error instanceof webhooks.PolarWebhookVerificationError;
		return data(
			{
				error: isInvalidSignature
					? "Invalid webhook signature"
					: "Invalid webhook payload",
			},
			{ status: isInvalidSignature ? 401 : 400 },
		);
	}

	const id = request.headers.get("webhook-id");
	if (!id) return data({ error: "Missing webhook ID" }, { status: 400 });
	if (
		event.type !== "order.paid" &&
		event.type !== "subscription.revoked" &&
		event.type !== "subscription.canceled" &&
		event.type !== "subscription.updated" &&
		event.type !== "subscription.active" &&
		event.type !== "subscription.uncanceled"
	)
		return data({ ignored: true });
	try {
		const customer = event.data.customer;
		if (!customer.id || !event.data.id)
			return data({ error: "Missing reference" }, { status: 400 });
		const identity = {
			id,
			provider: "polar" as const,
			providerCustomerId: customer.id,
			websiteCustomerId: customer.external_id ?? undefined,
		};
		if (event.type === "order.paid") {
			if (!event.data.product_id)
				return data({ error: "Missing product" }, { status: 400 });
			await processPaymentEvent({
				...identity,
				orderId: event.data.id,
				checkoutId: event.data.checkout_id ?? undefined,
				productId: event.data.product_id,
				subscriptionId: event.data.subscription_id ?? undefined,
				priceId: event.data.items[0]?.product_price_id ?? undefined,
			});
		} else {
			const subscription = event.data;
			await processPaymentEvent({
				...identity,
				subscriptionId: subscription.id,
				revokedAt:
					event.type === "subscription.revoked" &&
					subscription.customer_id === customer.id &&
					(subscription.status === "canceled" ||
						subscription.status === "unpaid")
						? (subscription.modified_at ?? subscription.ended_at ?? undefined)
						: undefined,
			});
		}
	} catch (error) {
		console.error("Polar webhook needs retry", id, error);
		return data({ error: "Billing event failed" }, { status: 503 });
	}
	return data({ success: true });
};
