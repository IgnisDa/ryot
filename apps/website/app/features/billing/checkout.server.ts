import { Effect } from "effect";
import { z } from "zod";

import {
	checkoutSession,
	type customerPurchase,
	type TProductTypes,
} from "~/drizzle/schema.server";
import { getDb, getPrices, getServerVariables } from "~/server/config.server";
import { fromPromise, WebsiteFailure } from "~/server/effect.server";

import { setCancellation } from "./checkout-status.server";
import type { Customer } from "./provisioning.server";
import { endSubscription, providerId, requestProvider } from "./subscriptions.server";

const paddleTransaction = z.object({
	data: z.object({
		status: z.string(),
		id: z.string().min(1),
		items: z.tuple([z.object({ price: z.object({ id: z.string() }) })]),
	}),
});
const polarCheckout = z.object({
	status: z.string(),
	id: z.string().min(1),
	product_id: z.string(),
	url: z.url({ protocol: /^https$/ }),
});

const paddleCheckout = Effect.fn(function* (
	customer: Customer,
	priceId: string,
	previous?: string,
) {
	const items = [{ quantity: 1, price_id: priceId }];
	const path = "/transactions";
	const transaction = Effect.fn(function* (endpoint: string, method?: string, body?: object) {
		const response = yield* requestProvider("paddle", endpoint, method, body);
		return paddleTransaction.parse(yield* fromPromise(() => response.json())).data;
	});
	let result: undefined | z.infer<typeof paddleTransaction>["data"];
	if (previous) {
		const endpoint = `${path}/${providerId(previous)}`;
		const existing = yield* transaction(endpoint);
		if (existing.id !== previous) {
			throw new Error("Unexpected transaction");
		}
		if (existing.status === "draft" || existing.status === "ready") {
			result =
				existing.items[0].price.id === priceId
					? existing
					: yield* transaction(endpoint, "PATCH", { items });
		} else if (existing.status !== "canceled") {
			return undefined;
		}
	}
	result ??= yield* transaction(path, "POST", {
		items,
		custom_data: { customerId: customer.id },
		customer_id: customer.paddleCustomerId ?? undefined,
	});
	if (result.status === "draft" || result.status === "ready") {
		return { url: null, id: result.id };
	}
	return undefined;
});

const polarCheckoutFor = Effect.fn(function* (
	customer: Customer,
	productId: string,
	products: string[],
	previous?: string,
) {
	const path = "/checkouts/";
	const checkout = Effect.fn(function* (endpoint: string, method?: string, body?: object) {
		const response = yield* requestProvider("polar", endpoint, method, body);
		return polarCheckout.parse(yield* fromPromise(() => response.json()));
	});
	let result: undefined | z.infer<typeof polarCheckout>;
	if (previous) {
		const endpoint = path + providerId(previous);
		const existing = yield* checkout(endpoint);
		if (existing.id !== previous) {
			throw new Error("Unexpected checkout");
		}
		if (existing.status === "open") {
			result =
				existing.product_id === productId
					? existing
					: yield* checkout(endpoint, "PATCH", { product_id: productId });
		} else if (existing.status !== "expired" && existing.status !== "failed") {
			return undefined;
		}
	}
	result ??= yield* checkout(path, "POST", {
		customer_email: customer.email,
		external_customer_id: customer.id,
		customer_id: customer.polarCustomerId ?? undefined,
		success_url: `${getServerVariables().FRONTEND_URL}/me`,
		products: [productId, ...products.filter((id) => id !== productId)],
	});
	if (result.status === "open") {
		return { id: result.id, url: result.url };
	}
	return undefined;
});

export const pendingPayment = (customerId: string, productType: TProductTypes) =>
	fromPromise(() =>
		getDb().query.billingEvent.findFirst({
			columns: { id: true },
			where: { customerId, productType, completedOn: { isNull: true } },
		}),
	);

export const startCheckout = Effect.fn(function* (
	customer: Customer & { purchases: readonly { productType: TProductTypes }[] },
	priceId: string,
) {
	const provider = customer.paymentProvider;
	const product = getPrices(provider).find((p) =>
		p.prices.some((price) => price.priceId === priceId),
	);
	const price = product?.prices.find((p) => p.priceId === priceId);
	if (!product || !price) {
		return undefined;
	}
	const productType = product.type;
	const customerId = customer.id;
	if (
		(productType === "cloud" && customer.deletingUserId !== null) ||
		customer.purchases.some((p) => p.productType === productType) ||
		(yield* pendingPayment(customerId, productType))
	) {
		return undefined;
	}
	const db = getDb();
	const previous = yield* fromPromise(() =>
		db.query.checkoutSession.findFirst({ where: { customerId, productType } }),
	);
	if (previous && previous.provider !== provider) {
		return undefined;
	}
	const result =
		provider === "paddle"
			? yield* paddleCheckout(customer, priceId, previous?.id)
			: price.productId &&
				(yield* polarCheckoutFor(
					customer,
					price.productId,
					product.prices.flatMap((p) => p.productId ?? []),
					previous?.id,
				));
	if (!result) {
		return undefined;
	}
	const { id } = result;
	yield* fromPromise(() =>
		db
			.insert(checkoutSession)
			.values({ id, provider, customerId, productType })
			.onConflictDoUpdate({
				set: { id },
				target: [checkoutSession.customerId, checkoutSession.productType],
			}),
	);
	return result;
});
export const cancelSubscription = Effect.fn(function* (
	customer: Customer,
	purchase: Pick<
		typeof customerPurchase.$inferSelect,
		"id" | "paymentProvider" | "providerSubscriptionId"
	>,
) {
	const { paymentProvider, providerSubscriptionId } = purchase;
	const owner = paymentProvider === "paddle" ? customer.paddleCustomerId : customer.polarCustomerId;
	if (!paymentProvider || !providerSubscriptionId || !owner) {
		return yield* new WebsiteFailure({ cause: "Subscription needs reconciliation" });
	}
	yield* endSubscription(paymentProvider, providerSubscriptionId, owner);
	setCancellation(purchase.id);
	return undefined;
});
