import {
	createCipheriv,
	createDecipheriv,
	createHash,
	randomBytes,
} from "node:crypto";
import { memoize } from "@ryot/ts-utils";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { z } from "zod";
import {
	billingEvent,
	customerPurchases,
	customers,
	type TPaymentProviders,
} from "~/drizzle/schema.server";
import { revokeCancellation, revokePurchaseInProgress } from "./caches.server";
import { getDb, getServerVariables } from "./config.server";
import {
	findCustomerById,
	findCustomerByPaddleId,
	findCustomerByPolarId,
} from "./customer-lookup.server";
import {
	provisionNewPurchase,
	sendPurchaseNotice,
	setPurchaseAccess,
} from "./provisioning.server";
import {
	checkCustomer,
	type PaymentEvent,
	purchaseData,
	subscriptionRequest,
	subscriptionState,
} from "./purchase";
import {
	getProductAndPlanTypeByPolarIds,
	getProductAndPlanTypeByPriceId,
} from "./utilities.server";

const getLocks = memoize(() =>
	drizzle(postgres(getServerVariables().DATABASE_URL, { max: 4 })),
);
const notice = z.discriminatedUnion("__typename", [
	z.object({ __typename: z.literal("self_hosted"), key: z.string() }),
	z.object({
		__typename: z.literal("cloud"),
		auth: z.discriminatedUnion("provider", [
			z.object({ provider: z.literal("google"), email: z.string() }),
			z.object({
				provider: z.literal("password"),
				username: z.string(),
				passwordChangeUrl: z.string(),
			}),
		]),
	}),
]);
function noticeKey() {
	return createHash("sha256")
		.update("ryot-website-billing-notice\0")
		.update(getServerVariables().SERVER_ADMIN_ACCESS_TOKEN)
		.digest();
}
function seal(details: z.infer<typeof notice>) {
	const iv = randomBytes(12);
	const cipher = createCipheriv("aes-256-gcm", noticeKey(), iv);
	return Buffer.concat([
		iv,
		cipher.update(JSON.stringify(details)),
		cipher.final(),
		cipher.getAuthTag(),
	]).toString("base64");
}
function open(value: string) {
	const bytes = Buffer.from(value, "base64");
	const cipher = createDecipheriv(
		"aes-256-gcm",
		noticeKey(),
		bytes.subarray(0, 12),
	);
	cipher.setAuthTag(bytes.subarray(-16));
	return notice.parse(
		JSON.parse(
			Buffer.concat([
				cipher.update(bytes.subarray(12, -16)),
				cipher.final(),
			]).toString(),
		),
	);
}

async function readSubscription(provider: TPaymentProviders, id: string) {
	const response = await fetch(
		subscriptionRequest(provider, id, getServerVariables()),
	);
	if (!response.ok) throw new Error("Subscription lookup failed");
	return subscriptionState(provider, await response.json());
}

export async function cancelSubscription(
	provider: TPaymentProviders,
	id: string,
	owner: string,
) {
	const state = await readSubscription(provider, id);
	if (state.id !== id || state.customerId !== owner)
		throw new Error("Subscription owner mismatch");
	const response = await fetch(
		subscriptionRequest(provider, id, getServerVariables(), true),
	);
	if (!response.ok) throw new Error("Cancellation failed");
}

export async function processPaymentEvent(event: PaymentEvent) {
	const linked =
		event.provider === "paddle"
			? await findCustomerByPaddleId(event.providerCustomerId)
			: await findCustomerByPolarId(event.providerCustomerId);
	const account =
		linked ??
		(event.websiteCustomerId
			? await findCustomerById(event.websiteCustomerId)
			: undefined);
	if (!account) throw new Error("Unmatched billing customer");
	await getLocks().transaction(async (tx) => {
		const [lock] = await tx.execute<{ acquired: boolean }>(
			sql`select pg_try_advisory_xact_lock(hashtextextended(${account.id},0)) as acquired`,
		);
		if (!lock.acquired) throw new Error("Customer is busy");
		const customer = await findCustomerById(account.id);
		if (!customer) throw new Error("Missing customer");
		checkCustomer(event, customer);
		await applyEvent(customer, event);
	});
}

async function applyEvent(
	customer: typeof customers.$inferSelect,
	event: PaymentEvent,
) {
	const db = getDb();
	const customerId = customer.id;
	const { id, provider, providerCustomerId, subscriptionId, orderId } = event;
	const eventFilter = and(
		eq(billingEvent.provider, provider),
		eq(billingEvent.id, id),
	);
	const seen = await db.query.billingEvent.findFirst({ where: eventFilter });
	if (seen && seen.customerId !== customerId)
		throw new Error("Event owner mismatch");
	if (seen?.completedOn) return;
	const state = subscriptionId
		? await readSubscription(provider, subscriptionId)
		: undefined;
	const planFor = ({
		priceId,
		productId,
	}: Pick<PaymentEvent, "priceId" | "productId">) =>
		provider === "paddle"
			? getProductAndPlanTypeByPriceId(priceId ?? "")
			: getProductAndPlanTypeByPolarIds(productId ?? "", priceId);
	const plan = planFor(state ?? event);
	if (
		!plan ||
		(orderId && state && planFor(event)?.productType !== plan.productType)
	)
		throw new Error("Unrecognized or conflicting purchase plan");
	const values = purchaseData(event, plan, state);
	const purchase = await db.query.customerPurchases.findFirst({
		where: and(
			eq(customerPurchases.paymentProvider, provider),
			subscriptionId
				? eq(customerPurchases.providerSubscriptionId, subscriptionId)
				: eq(customerPurchases.providerOrderId, orderId ?? ""),
		),
	});
	if (
		purchase &&
		(purchase.customerId !== customerId ||
			purchase.productType !== plan.productType)
	)
		throw new Error("Purchase owner or product mismatch");
	if (!purchase && !orderId)
		throw new Error("Subscription needs reconciliation");
	if (
		purchase &&
		(!state ||
			(purchase.providerUpdatedOn &&
				state.updatedOn < purchase.providerUpdatedOn))
	)
		return;
	if (
		purchase &&
		state &&
		purchase.providerUpdatedOn?.getTime() === state.updatedOn.getTime() &&
		purchase.renewOn?.getTime() === values.renewOn?.getTime() &&
		purchase.endsOn?.getTime() === values.endsOn?.getTime() &&
		purchase.isTrial === values.isTrial &&
		purchase.providerPriceId === values.providerPriceId &&
		Boolean(purchase.cancelledOn) === Boolean(values.cancelledOn)
	) {
		return undefined;
	}
	const active = await db.query.customerPurchases.findFirst({
		where: and(
			eq(customerPurchases.customerId, customerId),
			eq(customerPurchases.productType, plan.productType),
			isNull(customerPurchases.cancelledOn),
		),
	});
	if (active && active.id !== purchase?.id) {
		if (values.cancelledOn && purchase?.cancelledOn) return;
		throw new Error("Conflicting active purchase");
	}
	if (!purchase && !seen && values.cancelledOn) return;
	if (!seen) {
		const pending = await db.query.billingEvent.findFirst({
			where: and(
				eq(billingEvent.customerId, customerId),
				isNull(billingEvent.completedOn),
				or(
					eq(billingEvent.productType, plan.productType),
					isNull(billingEvent.productType),
				),
			),
		});
		if (pending) throw new Error("Earlier event awaiting retry");
		await db.transaction(async (tx) => {
			await tx
				.insert(billingEvent)
				.values({ id, provider, customerId, productType: plan.productType });
			if (orderId)
				await tx
					.update(customers)
					.set(
						provider === "paddle"
							? { paddleCustomerId: providerCustomerId }
							: { polarCustomerId: providerCustomerId },
					)
					.where(eq(customers.id, customerId));
		});
	}
	if (purchase) {
		if (
			Boolean(purchase.cancelledOn) !== Boolean(values.cancelledOn) ||
			(plan.productType === "self_hosted" &&
				!values.cancelledOn &&
				purchase.renewOn?.getTime() !== values.renewOn?.getTime())
		)
			await setPurchaseAccess(
				customer,
				plan.productType,
				!values.cancelledOn,
				values.renewOn,
			);
	} else if (values.cancelledOn) {
		await setPurchaseAccess(customer, plan.productType, false, values.renewOn);
	} else if (!seen?.notifiedOn) {
		let details: z.infer<typeof notice>;
		if (seen?.notice) details = open(seen.notice);
		else {
			const result = await provisionNewPurchase(
				customer,
				plan.productType,
				values.renewOn,
			);
			details = notice.parse(result.details);
			const encrypted = seal(details);
			await db.transaction(async (tx) => {
				await tx
					.update(customers)
					.set(
						plan.productType === "cloud"
							? { ryotUserId: result.ryotUserId }
							: { unkeyKeyId: result.unkeyKeyId },
					)
					.where(eq(customers.id, customerId));
				await tx
					.update(billingEvent)
					.set({ notice: encrypted })
					.where(eventFilter);
			});
		}
		await sendPurchaseNotice(customer, plan.planType, values.renewOn, details);
		await db
			.update(billingEvent)
			.set({ notice: null, notifiedOn: new Date() })
			.where(eventFilter);
	}
	const now = new Date();
	await db.transaction(async (tx) => {
		if (purchase)
			await tx
				.update(customerPurchases)
				.set({ ...values, updatedOn: now })
				.where(eq(customerPurchases.id, purchase.id));
		else await tx.insert(customerPurchases).values({ ...values, customerId });
		await tx
			.update(billingEvent)
			.set({ notice: null, completedOn: now })
			.where(eventFilter);
	});
	if (purchase && values.cancelledOn) revokeCancellation(purchase.id);
	if (orderId) revokePurchaseInProgress(customerId, plan.productType);
}
