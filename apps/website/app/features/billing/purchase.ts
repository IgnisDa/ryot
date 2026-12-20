import { z } from "zod";

import type { TPaymentProviders, TPlanTypes, TProductTypes } from "../../drizzle/schema.server";

export type PaymentEvent = {
	id: string;
	orderId?: string;
	priceId?: string;
	revokedAt?: string;
	productId?: string;
	checkoutId?: string;
	subscriptionId?: string;
	providerCustomerId: string;
	websiteCustomerId?: string;
	provider: TPaymentProviders;
};

const date = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
const common = z.object({
	id: z.string().min(1),
	customer_id: z.string().min(1),
	status: z.enum(["active", "trialing", "canceled", "paused", "past_due", "unpaid"]),
});
const paddle = z.object({
	data: common.extend({
		updated_at: date,
		canceled_at: date.nullish(),
		current_billing_period: z.object({ ends_at: date }).nullable(),
		items: z.tuple([z.object({ price: z.object({ id: z.string().min(1) }) })]),
		scheduled_change: z.object({ action: z.string(), effective_at: date }).nullish(),
	}),
});
const polar = common.extend({
	created_at: date,
	ends_at: date.nullish(),
	current_period_end: date,
	ended_at: date.nullish(),
	modified_at: date.nullable(),
	product_id: z.string().min(1),
	cancel_at_period_end: z.boolean(),
	prices: z.tuple([z.object({ id: z.string().min(1) })]),
	status: common.shape.status.or(z.enum(["trial_ended", "incomplete", "incomplete_expired"])),
});

type Plan = { planType: TPlanTypes; productType: TProductTypes };

export function latestRevocation(event: PaymentEvent, incoming: PaymentEvent) {
	const saved = date.safeParse(event.revokedAt).data;
	if (event === incoming || event.subscriptionId !== incoming.subscriptionId) {
		return saved;
	}
	const received = date.safeParse(incoming.revokedAt).data;
	return received && (!saved || received > saved) ? received : saved;
}

export function checkCustomer(
	event: PaymentEvent,
	account: { id: string; polarCustomerId: null | string; paddleCustomerId: null | string },
) {
	const linked = event.provider === "paddle" ? account.paddleCustomerId : account.polarCustomerId;
	if (
		(linked && linked !== event.providerCustomerId) ||
		(event.websiteCustomerId && account.id !== event.websiteCustomerId)
	) {
		throw new Error("Billing customer mismatch");
	}
}

export function subscriptionState(provider: TPaymentProviders, value: unknown) {
	if (provider === "paddle") {
		const { data: s } = paddle.parse(value);
		return {
			id: s.id,
			status: s.status,
			productId: undefined,
			updatedOn: s.updated_at,
			canceled: s.canceled_at,
			customerId: s.customer_id,
			priceId: s.items[0].price.id,
			periodEnd: s.current_billing_period?.ends_at,
			endsOn: s.scheduled_change?.action === "cancel" ? s.scheduled_change.effective_at : null,
		};
	}
	const s = polar.parse(value);
	return {
		id: s.id,
		status: s.status,
		canceled: s.ended_at,
		priceId: s.prices[0].id,
		productId: s.product_id,
		customerId: s.customer_id,
		periodEnd: s.current_period_end,
		updatedOn: s.modified_at ?? s.created_at,
		endsOn: s.cancel_at_period_end ? (s.ends_at ?? s.current_period_end) : null,
	};
}

export function purchaseData(
	event: PaymentEvent,
	plan: Plan,
	state: undefined | ReturnType<typeof subscriptionState>,
	revokedAt?: Date,
) {
	const lifetime = plan.planType === "lifetime";
	if (
		lifetime
			? !event.orderId || !!event.subscriptionId
			: (!state && !revokedAt) || !event.subscriptionId
	) {
		throw new Error("Missing or incompatible purchase reference");
	}
	if (
		state &&
		(state.customerId !== event.providerCustomerId || state.id !== event.subscriptionId)
	) {
		throw new Error("Provider subscription ownership mismatch");
	}
	const cancelledOn =
		revokedAt ?? (state?.status === "canceled" ? (state.canceled ?? state.updatedOn) : null);
	const enabled =
		!cancelledOn && (!state || state.status === "active" || state.status === "trialing");
	const renewOn = state?.endsOn ?? state?.periodEnd ?? null;
	if (enabled && !lifetime && !renewOn) {
		throw new Error("No provider billing period");
	}
	return {
		renewOn,
		cancelledOn,
		planType: plan.planType,
		productType: plan.productType,
		endsOn: state?.endsOn ?? null,
		paymentProvider: event.provider,
		isTrial: state?.status === "trialing",
		isSuspended: !enabled && cancelledOn === null,
		providerOrderId: lifetime ? event.orderId : null,
		providerSubscriptionId: event.subscriptionId ?? null,
		providerUpdatedOn: state?.updatedOn ?? revokedAt ?? null,
		providerPriceId: state?.priceId ?? event.priceId ?? null,
		providerProductId: state?.productId ?? event.productId ?? null,
	};
}
