import { EventName } from "@paddle/paddle-node-sdk";
import { data } from "react-router";
import { processPaymentEvent } from "~/lib/billing.server";
import {
	getServerVariables,
	paddleCustomDataSchema,
} from "~/lib/config.server";
import { getPaddleServerClient } from "~/lib/utilities.server";
import type { Route } from "./+types/paddle-webhook";

export const action = async ({ request }: Route.ActionArgs) => {
	const paddleSignature = request.headers.get("paddle-signature");
	if (!paddleSignature)
		return data({ error: "No paddle signature" }, { status: 401 });

	const serverVariables = getServerVariables();
	const paddleClient = getPaddleServerClient();
	const requestBody = await request.text();
	let eventData: Awaited<ReturnType<typeof paddleClient.webhooks.unmarshal>>;
	try {
		eventData = await paddleClient.webhooks.unmarshal(
			requestBody,
			serverVariables.PADDLE_WEBHOOK_SECRET_KEY,
			paddleSignature,
		);
	} catch (error) {
		console.error("Paddle webhook validation failed:", error);
		const isInvalidSignature =
			error instanceof Error &&
			error.message.toLowerCase().includes("signature verification failed");
		return data(
			{
				error: isInvalidSignature
					? "Invalid paddle signature"
					: "Invalid webhook payload",
			},
			{ status: isInvalidSignature ? 401 : 400 },
		);
	}
	if (!eventData)
		return data(
			{ error: "No event data found in request body" },
			{ status: 400 },
		);

	const { eventId, eventType, data: payload } = eventData;
	if (!eventId) return data({ error: "Missing event ID" }, { status: 400 });
	try {
		if (eventType === EventName.TransactionCompleted) {
			const priceId =
				payload.details?.lineItems.length === 1
					? payload.details.lineItems[0]?.priceId
					: undefined;
			if (!payload.customerId || !payload.id || !priceId)
				return data({ error: "Invalid purchase" }, { status: 400 });
			await processPaymentEvent({
				priceId,
				id: eventId,
				provider: "paddle",
				orderId: payload.id,
				checkoutId: payload.id,
				providerCustomerId: payload.customerId,
				subscriptionId: payload.subscriptionId ?? undefined,
				websiteCustomerId: paddleCustomDataSchema.safeParse(payload.customData)
					.data?.customerId,
			});
		} else if (
			eventType === EventName.SubscriptionCanceled ||
			eventType === EventName.SubscriptionPastDue ||
			eventType === EventName.SubscriptionPaused ||
			eventType === EventName.SubscriptionResumed ||
			eventType === EventName.SubscriptionUpdated
		) {
			if (!payload.id || !payload.customerId)
				return data({ error: "Invalid subscription" }, { status: 400 });
			await processPaymentEvent({
				id: eventId,
				provider: "paddle",
				subscriptionId: payload.id,
				providerCustomerId: payload.customerId,
				revokedAt:
					eventType === EventName.SubscriptionCanceled &&
					payload.status === "canceled"
						? payload.updatedAt
						: undefined,
			});
		}
	} catch (error) {
		console.error("Paddle webhook needs retry", eventId, error);
		return data({ error: "Billing event failed" }, { status: 503 });
	}
	return data({ success: true });
};
