import { randomUuid } from "@ryot-io/testing/random";
import { webRequest } from "@ryot-io/testing/web-request";
import { hmacDigest } from "@ryot-io/ts-utils/crypto";
import { Clock, DateTime, Effect, Schema } from "effect";

import { findPaymentPlan } from "../../../app/features/billing/catalog";
import { paddleSecret, polarSecret, providerStates } from "./harness";

type Payment = {
	owner?: string;
	eventId?: string;
	orderId?: string;
	periodEnd?: string;
	updatedOn?: string;
	customerId?: string;
	cancelAtEnd?: boolean;
	subscriptionId?: string;
	providerCustomerId: string;
	product?: "cloud" | "self_hosted";
	kind?: "paid" | "resumed" | "cancelled";
	plan?: "yearly" | "monthly" | "lifetime";
	status?: "active" | "canceled" | "trialing" | "past_due" | "trial_ended";
};

const recordSubscription = (
	origin: string,
	provider: "polar" | "paddle",
	input: Payment,
	now: string,
	price?: { priceId?: string; productId?: string },
) => {
	if (input.plan === "lifetime") {
		return null;
	}
	const id =
		input.subscriptionId ?? `sub_${input.providerCustomerId}_${input.product ?? "self_hosted"}`;
	const common = {
		id,
		customer_id: input.owner ?? input.providerCustomerId,
		status: input.status ?? (input.kind === "cancelled" ? "canceled" : "active"),
	};
	const end = input.periodEnd ?? "2031-01-02T12:00:00Z";
	const updated = input.updatedOn ?? now;
	const states = providerStates.get(origin);
	if (!states) {
		throw new Error("No provider fixture for this website");
	}
	if (provider === "paddle") {
		states.set(`/subscriptions/${id}`, {
			data: {
				...common,
				updated_at: updated,
				current_billing_period: { ends_at: end },
				items: [{ price: { id: price?.priceId } }],
				scheduled_change: input.cancelAtEnd ? { action: "cancel", effective_at: end } : null,
			},
		});
	} else {
		states.set(`/v1/subscriptions/${id}`, {
			...common,
			created_at: now,
			modified_at: updated,
			current_period_end: end,
			product_id: price?.productId,
			prices: [{ id: price?.priceId }],
			cancel_at_period_end: input.cancelAtEnd ?? false,
		});
	}
	return id;
};

const encodeBody = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export const deliverPaddleEvent = Effect.fn(function* (
	origin: string,
	input: Payment & { invalidSignature?: boolean },
) {
	const price = findPaymentPlan(
		"paddle",
		"sandbox",
		(product, candidate) =>
			product === (input.product ?? "self_hosted") && candidate.name === (input.plan ?? "monthly"),
		["active"],
	)?.price;
	const priceId = price?.priceId;
	const subscriptionId = recordSubscription(
		origin,
		"paddle",
		input,
		DateTime.formatIso(yield* DateTime.now),
		price,
	);
	const kind = input.kind ?? "paid";
	const body = yield* encodeBody({
		event_id: input.eventId ?? (yield* randomUuid),
		occurred_at: DateTime.formatIso(yield* DateTime.now),
		event_type: {
			paid: "transaction.completed",
			resumed: "subscription.resumed",
			cancelled: "subscription.canceled",
		}[kind],
		data: {
			items: [],
			subscription_id: subscriptionId,
			customer_id: input.providerCustomerId,
			custom_data: input.customerId && { customerId: input.customerId },
			id:
				kind === "paid" ? (input.orderId ?? input.eventId ?? (yield* randomUuid)) : subscriptionId,
			...(kind === "paid"
				? { payments: [], details: { tax_rates_used: [], line_items: [{ price_id: priceId }] } }
				: { billing_cycle: { frequency: 1, interval: "month" } }),
		},
	});
	const timestamp = Math.floor((yield* Clock.currentTimeMillis) / 1000);
	const signature = Buffer.from(
		hmacDigest("sha256", input.invalidSignature ? "other" : paddleSecret, `${timestamp}:${body}`),
	).toString("hex");
	return yield* webRequest(new URL("/paddle-webhook", origin), {
		body,
		method: "POST",
		headers: { "Paddle-Signature": `ts=${timestamp};h1=${signature}` },
	});
});

export const deliverPolarEvent = Effect.fn(function* (
	origin: string,
	input: Payment & { invalidSignature?: boolean },
) {
	const price = findPaymentPlan(
		"polar",
		"sandbox",
		(product, candidate) =>
			product === (input.product ?? "self_hosted") && candidate.name === (input.plan ?? "monthly"),
		["active"],
	)?.price;
	const id = input.eventId ?? (yield* randomUuid);
	const subscriptionId = recordSubscription(
		origin,
		"polar",
		input,
		DateTime.formatIso(yield* DateTime.now),
		price,
	);
	const body = yield* encodeBody({
		type: { paid: "order.paid", resumed: "subscription.active", cancelled: "subscription.revoked" }[
			input.kind ?? "paid"
		],
		data: {
			product_id: price?.productId,
			subscription_id: subscriptionId,
			items: [{ product_price_id: price?.priceId }],
			customer: { id: input.providerCustomerId, external_id: input.customerId },
			id: input.kind && input.kind !== "paid" ? subscriptionId : (input.orderId ?? id),
		},
	});
	const timestamp = Math.floor((yield* Clock.currentTimeMillis) / 1000);
	const signature = Buffer.from(
		hmacDigest(
			"sha256",
			input.invalidSignature ? "other" : polarSecret,
			`${id}.${timestamp}.${body}`,
		),
	).toString("base64");
	return yield* webRequest(new URL("/polar-webhook", origin), {
		body,
		method: "POST",
		headers: {
			"Webhook-Id": id,
			"Webhook-Timestamp": String(timestamp),
			"Webhook-Signature": `v1,${signature}`,
		},
	});
});
