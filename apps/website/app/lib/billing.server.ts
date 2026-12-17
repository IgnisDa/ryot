import {
	createCipheriv,
	createDecipheriv,
	createHash,
	randomBytes,
} from "node:crypto";
import dayjs from "dayjs";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import {
	billingEvent,
	checkoutSession,
	customerPurchases,
	customers,
} from "~/drizzle/schema.server";
import {
	revokeCancellation,
	revokePurchaseInProgress,
	setPurchaseInProgress,
} from "./caches.server";
import { GRACE_PERIOD, getDb, getServerVariables } from "./config.server";
import { withCustomerLock } from "./customer-lock.server";
import {
	findCustomerByPaddleId,
	findCustomerByPolarId,
} from "./customer-lookup.server";
import { readSubscription } from "./provider.server";
import {
	getCloudAuthDetails,
	registerCloudUser,
	sendPurchaseNotice,
	setPurchaseAccess,
} from "./provisioning.server";
import { checkCustomer, type PaymentEvent, purchaseData } from "./purchase";
import {
	createUnkeyKey,
	getProductAndPlanTypeByPolarIds,
	getProductAndPlanTypeByPriceId,
} from "./utilities.server";

function noticeKey() {
	return createHash("sha256")
		.update("ryot-website-billing-notice\0")
		.update(getServerVariables().SERVER_ADMIN_ACCESS_TOKEN)
		.digest();
}
function seal(key: string) {
	const iv = randomBytes(12);
	const cipher = createCipheriv("aes-256-gcm", noticeKey(), iv);
	return Buffer.concat([
		iv,
		cipher.update(key),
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
	return Buffer.concat([
		cipher.update(bytes.subarray(12, -16)),
		cipher.final(),
	]).toString();
}

function eventFilter({ provider, id }: PaymentEvent) {
	return and(eq(billingEvent.provider, provider), eq(billingEvent.id, id));
}

export async function processPaymentEvent(event: PaymentEvent) {
	const linked =
		event.provider === "paddle"
			? await findCustomerByPaddleId(event.providerCustomerId)
			: await findCustomerByPolarId(event.providerCustomerId);
	const customerId = linked?.id ?? event.websiteCustomerId;
	if (!customerId) throw new Error("Unmatched billing customer");
	await withCustomerLock(customerId, async (customer) => {
		checkCustomer(event, customer);
		const seen = await getDb().query.billingEvent.findFirst({
			where: eventFilter(event),
		});
		if (seen && seen.customerId !== customer.id)
			throw new Error("Event owner mismatch");
		if (seen?.completedOn) return;
		const checkpoint =
			seen ??
			(
				await getDb().query.billingEvent.findMany({
					where: and(
						eq(billingEvent.customerId, customer.id),
						eq(billingEvent.provider, event.provider),
						isNull(billingEvent.completedOn),
					),
				})
			).find(({ pending }) =>
				event.subscriptionId
					? pending?.subscriptionId === event.subscriptionId
					: event.orderId && pending?.orderId === event.orderId,
			);
		if (checkpoint?.pending) checkCustomer(checkpoint.pending, customer);
		await applyEvent(customer, event, checkpoint);
	});
}

type Customer = typeof customers.$inferSelect;
type Checkpoint = typeof billingEvent.$inferSelect;
type Purchase = typeof customerPurchases.$inferSelect;

async function provision(
	customer: Customer,
	event: PaymentEvent,
	values: Pick<Purchase, "renewOn" | "productType" | "planType" | "endsOn">,
	pending?: Checkpoint,
) {
	const db = getDb();
	const { productType, renewOn } = values;
	let userId = customer.ryotUserId;
	let key = pending?.encryptedKey ? open(pending.encryptedKey) : undefined;
	if (productType === "cloud" && !userId) {
		userId = await registerCloudUser(customer);
		await db
			.update(customers)
			.set({ ryotUserId: userId })
			.where(eq(customers.id, customer.id));
	} else if (productType === "self_hosted" && !customer.unkeyKeyId) {
		const created = await createUnkeyKey(
			customer,
			renewOn ? dayjs(renewOn).add(GRACE_PERIOD, "days") : undefined,
		);
		key = created.key;
		await db.transaction(async (tx) => {
			await tx
				.update(customers)
				.set({ unkeyKeyId: created.keyId })
				.where(eq(customers.id, customer.id));
			await tx
				.update(billingEvent)
				.set({ encryptedKey: seal(created.key) })
				.where(eventFilter(event));
		});
	} else {
		await setPurchaseAccess(customer, productType, true, renewOn);
	}
	if (pending?.notifiedOn) return;
	if (productType === "cloud" && userId) {
		await sendPurchaseNotice(customer, values, {
			__typename: "cloud",
			auth: await getCloudAuthDetails(userId, customer),
		});
	} else {
		await sendPurchaseNotice(customer, values, {
			__typename: "self_hosted",
			key: key ?? "API key reactivated with new expiry",
		});
	}
	await db
		.update(billingEvent)
		.set({ encryptedKey: null, notifiedOn: new Date() })
		.where(eventFilter(event));
}

async function paymentValues(
	customer: Customer,
	event: PaymentEvent,
	purchase: Purchase | undefined,
) {
	const { provider, subscriptionId, orderId } = event;
	let state: Awaited<ReturnType<typeof readSubscription>> | undefined;
	if (subscriptionId) {
		try {
			state = await readSubscription(provider, subscriptionId);
		} catch (error) {
			const owner =
				provider === "paddle"
					? customer.paddleCustomerId
					: customer.polarCustomerId;
			const timestamp = z.iso
				.datetime({ offset: true })
				.safeParse(event.revokedAt);
			if (!purchase || owner !== event.providerCustomerId || !timestamp.success)
				throw error;
			const providerUpdatedOn = new Date(timestamp.data);
			if (
				purchase.cancelledOn ||
				(purchase.providerUpdatedOn &&
					providerUpdatedOn <= purchase.providerUpdatedOn)
			)
				return;
			return {
				providerUpdatedOn,
				isTrial: false,
				cancelledOn: null,
				isSuspended: true,
				endsOn: purchase.endsOn,
				renewOn: purchase.renewOn,
				planType: purchase.planType,
				productType: purchase.productType,
				providerPriceId: purchase.providerPriceId,
			};
		}
	}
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
	return purchaseData(event, plan, state);
}

async function applyEvent(
	customer: Customer,
	incoming: PaymentEvent,
	pending?: Checkpoint,
) {
	const db = getDb();
	const customerId = customer.id;
	const event = pending?.pending ?? incoming;
	if (incoming.revokedAt && event.subscriptionId === incoming.subscriptionId)
		event.revokedAt = incoming.revokedAt;
	const { id, provider, providerCustomerId, subscriptionId, orderId } = event;
	const purchase = await db.query.customerPurchases.findFirst({
		where: and(
			eq(customerPurchases.paymentProvider, provider),
			subscriptionId
				? eq(customerPurchases.providerSubscriptionId, subscriptionId)
				: eq(customerPurchases.providerOrderId, orderId ?? ""),
		),
	});
	if (purchase && purchase.customerId !== customerId)
		throw new Error("Purchase owner mismatch");
	if (!purchase && !orderId)
		throw new Error("Subscription needs reconciliation");
	const values = await paymentValues(customer, event, purchase);
	if (!values) return;
	const { productType, providerUpdatedOn } = values;
	if (
		(purchase && purchase.productType !== productType) ||
		(pending && pending.productType !== productType)
	)
		throw new Error("Purchase product mismatch");
	if (
		providerUpdatedOn &&
		purchase?.providerUpdatedOn &&
		providerUpdatedOn < purchase.providerUpdatedOn
	) {
		if (pending) throw new Error("Stale subscription during retry");
		return;
	}
	if (
		!pending &&
		purchase &&
		(!providerUpdatedOn ||
			(purchase.providerUpdatedOn?.getTime() === providerUpdatedOn.getTime() &&
				purchase.renewOn?.getTime() === values.renewOn?.getTime() &&
				purchase.endsOn?.getTime() === values.endsOn?.getTime() &&
				purchase.isTrial === values.isTrial &&
				purchase.isSuspended === values.isSuspended &&
				purchase.providerPriceId === values.providerPriceId &&
				Boolean(purchase.cancelledOn) === Boolean(values.cancelledOn)))
	)
		return;
	const active = await db.query.customerPurchases.findFirst({
		where: and(
			eq(customerPurchases.customerId, customerId),
			eq(customerPurchases.productType, productType),
			isNull(customerPurchases.cancelledOn),
		),
	});
	if (active && active.id !== purchase?.id) {
		if (values.cancelledOn && purchase?.cancelledOn) return;
		throw new Error("Conflicting active purchase");
	}
	if (!pending) {
		await db.transaction(async (tx) => {
			await tx.insert(billingEvent).values({
				id,
				provider,
				customerId,
				pending: event,
				productType,
			});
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
	const enabled = !values.cancelledOn && !values.isSuspended;
	if (purchase) {
		if (
			pending ||
			enabled !== (!purchase.cancelledOn && !purchase.isSuspended) ||
			(productType === "self_hosted" &&
				enabled &&
				purchase.renewOn?.getTime() !== values.renewOn?.getTime())
		)
			await setPurchaseAccess(customer, productType, enabled, values.renewOn);
	} else if (enabled) {
		setPurchaseInProgress(customerId, productType);
		await provision(customer, event, values, pending);
	} else {
		const resource =
			productType === "cloud" ? customer.ryotUserId : customer.unkeyKeyId;
		if (pending && resource)
			await setPurchaseAccess(customer, productType, false, values.renewOn);
		if (values.isSuspended) return;
	}
	const now = new Date();
	await db.transaction(async (tx) => {
		if (purchase)
			await tx
				.update(customerPurchases)
				.set({ ...values, updatedOn: now })
				.where(eq(customerPurchases.id, purchase.id));
		else if (enabled)
			await tx.insert(customerPurchases).values({ ...values, customerId });
		if (event.checkoutId)
			await tx
				.delete(checkoutSession)
				.where(
					and(
						eq(checkoutSession.customerId, customerId),
						eq(checkoutSession.productType, productType),
						eq(checkoutSession.provider, provider),
						eq(checkoutSession.id, event.checkoutId),
					),
				);
		await tx
			.update(billingEvent)
			.set({ pending: null, encryptedKey: null, completedOn: now })
			.where(eventFilter(event));
	});
	if (purchase && values.cancelledOn) revokeCancellation(purchase.id);
	if (orderId) revokePurchaseInProgress(customerId, productType);
}
