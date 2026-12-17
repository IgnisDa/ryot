import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import {
	billingEvent,
	checkoutSession,
	type customerPurchases,
	type customers,
	type TProductTypes,
} from "~/drizzle/schema.server";
import {
	getDb,
	getPolarProducts,
	getPrices,
	getServerVariables,
} from "./config.server";
import { withCustomerLock } from "./customer-lock.server";
import { providerId, requestProvider } from "./provider.server";
import { getOpenPurchases } from "./utilities.server";

type Customer = typeof customers.$inferSelect;

export function unlinked(purchase: typeof customerPurchases.$inferSelect) {
	return (
		!purchase.isGrant &&
		!purchase.providerSubscriptionId &&
		!purchase.providerOrderId
	);
}

const paddleTransaction = z.object({
	data: z.object({
		id: z.string().min(1),
		status: z.string(),
		items: z.tuple([z.object({ price: z.object({ id: z.string() }) })]),
	}),
});
const polarCheckout = z.object({
	id: z.string().min(1),
	url: z.url({ protocol: /^https$/ }),
	status: z.string(),
	product_id: z.string(),
});

async function paddleCheckout(
	customer: Customer,
	priceId: string,
	previous?: string,
) {
	const items = [{ price_id: priceId, quantity: 1 }];
	const path = "/transactions";
	const transaction = async (
		endpoint: string,
		method?: string,
		body?: object,
	) => {
		const response = await requestProvider("paddle", endpoint, method, body);
		return paddleTransaction.parse(await response.json()).data;
	};
	let result: z.infer<typeof paddleTransaction>["data"] | undefined;
	if (previous) {
		const endpoint = `${path}/${providerId(previous)}`;
		const existing = await transaction(endpoint);
		if (existing.id !== previous) throw new Error("Unexpected transaction");
		if (existing.status === "draft" || existing.status === "ready") {
			result =
				existing.items[0].price.id === priceId
					? existing
					: await transaction(endpoint, "PATCH", { items });
		} else if (existing.status !== "canceled") return;
	}
	result ??= await transaction(path, "POST", {
		items,
		custom_data: { customerId: customer.id },
		customer_id: customer.paddleCustomerId ?? undefined,
	});
	if (result.status === "draft" || result.status === "ready")
		return { id: result.id, url: null };
}

async function polarCheckoutFor(
	customer: Customer,
	productId: string,
	products: string[],
	previous?: string,
) {
	const path = "/checkouts/";
	const checkout = async (endpoint: string, method?: string, body?: object) => {
		const response = await requestProvider("polar", endpoint, method, body);
		return polarCheckout.parse(await response.json());
	};
	let result: z.infer<typeof polarCheckout> | undefined;
	if (previous) {
		const endpoint = path + providerId(previous);
		const existing = await checkout(endpoint);
		if (existing.id !== previous) throw new Error("Unexpected checkout");
		if (existing.status === "open") {
			result =
				existing.product_id === productId
					? existing
					: await checkout(endpoint, "PATCH", { product_id: productId });
		} else if (existing.status !== "expired" && existing.status !== "failed")
			return;
	}
	result ??= await checkout(path, "POST", {
		customer_email: customer.email,
		customer_id: customer.polarCustomerId ?? undefined,
		external_customer_id: customer.id,
		success_url: `${getServerVariables().FRONTEND_URL}/me`,
		products: [productId, ...products.filter((id) => id !== productId)],
	});
	if (result.status === "open") return { id: result.id, url: result.url };
}

export function pendingPayment(customerId: string, productType: TProductTypes) {
	return getDb().query.billingEvent.findFirst({
		where: and(
			eq(billingEvent.customerId, customerId),
			eq(billingEvent.productType, productType),
			isNull(billingEvent.completedOn),
		),
	});
}

export function startCheckout(
	customerId: string,
	provider: Customer["paymentProvider"],
	priceId: string,
) {
	const catalog = provider === "paddle" ? getPrices() : getPolarProducts();
	const product = catalog.find((p) =>
		p.prices.some((price) => price.priceId === priceId),
	);
	const price = product?.prices.find((p) => p.priceId === priceId);
	if (!product || !price?.priceId) return;
	const productType = product.type;
	return withCustomerLock(customerId, async (customer) => {
		const db = getDb();
		const purchases = await getOpenPurchases(customer.id);
		if (
			customer.paymentProvider !== provider ||
			purchases.some((p) => unlinked(p) || p.productType === productType) ||
			(await pendingPayment(customer.id, productType))
		)
			return;
		const previous = await db.query.checkoutSession.findFirst({
			where: and(
				eq(checkoutSession.customerId, customer.id),
				eq(checkoutSession.productType, productType),
			),
		});
		if (previous && previous.provider !== provider) return;
		const result =
			provider === "paddle"
				? await paddleCheckout(customer, priceId, previous?.id)
				: price.productId &&
					(await polarCheckoutFor(
						customer,
						price.productId,
						product.prices.flatMap((p) => p.productId ?? []),
						previous?.id,
					));
		if (!result) return;
		const { id } = result;
		await db
			.insert(checkoutSession)
			.values({ id, provider, customerId, productType })
			.onConflictDoUpdate({
				target: [checkoutSession.customerId, checkoutSession.productType],
				set: { id },
			});
		return result;
	});
}
