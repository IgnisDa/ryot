import PurchaseCompleteEmail from "@ryot-io/email-templates/emails/purchase-complete";
import dayjs, { type Dayjs } from "dayjs";
import { and, eq, isNull, sql } from "drizzle-orm";
import { DateTime, Effect } from "effect";

import { billingEvent, checkoutSession, customer, customerPurchase } from "~/drizzle/schema.server";
import {
	revokeCancellation,
	revokePurchaseInProgress,
} from "~/features/billing/checkout-status.server";
import { formatLongDate } from "~/lib/general";
import { getDb, paymentEnvironment } from "~/server/config.server";
import { fromPromise, WebsiteFailure } from "~/server/effect.server";
import { revokeProvisioning } from "~/server/instance-admin.server";
import { sendEmail } from "~/server/mail.server";
import { transact, type Transaction } from "~/server/transaction.server";

import { findPaymentPlan } from "./catalog";
import { withCustomerLock } from "./customer-lock.server";
import { openNotice, sealNotice } from "./notice.server";
import { issueProKey } from "./pro-key.server";
import {
	cloudPurchaseNotice,
	type Customer,
	provisionCloudUser,
	setPurchaseAccess,
	updateKeyAccess,
} from "./provisioning.server";
import { checkCustomer, latestRevocation, type PaymentEvent, purchaseData } from "./purchase";
import { formatDateToNaiveDate } from "./renewal";
import { readSubscription } from "./subscriptions.server";

const findCustomer = Effect.fn(function* (event: PaymentEvent) {
	const existing = yield* fromPromise(() =>
		getDb().query.customer.findFirst({
			where:
				event.provider === "paddle"
					? { paddleCustomerId: event.providerCustomerId }
					: { polarCustomerId: event.providerCustomerId },
		}),
	);
	if (existing || !event.websiteCustomerId) {
		return existing;
	}
	const id = event.websiteCustomerId;
	return yield* fromPromise(() => getDb().query.customer.findFirst({ where: { id } }));
});

const eventFilter = (event: PaymentEvent) =>
	and(eq(billingEvent.provider, event.provider), eq(billingEvent.id, event.id));

const recordEvent = Effect.fn(function* (
	event: PaymentEvent,
	customerId: string,
	productType: typeof customerPurchase.$inferSelect.productType,
) {
	return yield* transact((tx) =>
		Effect.gen(function* () {
			const result = (yield* fromPromise(() =>
				tx
					.insert(billingEvent)
					.values({
						customerId,
						productType,
						id: event.id,
						pending: event,
						provider: event.provider,
					})
					.onConflictDoNothing()
					.returning(),
			)).at(0);
			if (!result) {
				return yield* new WebsiteFailure({ cause: "Billing event or product is already pending" });
			}
			if (event.orderId) {
				const providerCustomer =
					event.provider === "paddle"
						? { paddleCustomerId: event.providerCustomerId }
						: { polarCustomerId: event.providerCustomerId };
				yield* fromPromise(() =>
					tx.update(customer).set(providerCustomer).where(eq(customer.id, customerId)),
				);
			}
			return result;
		}),
	);
});

const completeEvent = (tx: Transaction, event: PaymentEvent, now: Date) =>
	fromPromise(() =>
		tx
			.update(billingEvent)
			.set({ notice: null, pending: null, completedOn: now })
			.where(eventFilter(event)),
	);

const processEvent = Effect.fn(function* (account: Customer, incoming: PaymentEvent) {
	const db = getDb();
	yield* Effect.try({
		try: () => checkCustomer(incoming, account),
		catch: (cause) => new WebsiteFailure({ cause }),
	});
	const previous = yield* fromPromise(() =>
		db.query.billingEvent.findFirst({ where: { id: incoming.id, provider: incoming.provider } }),
	);
	if (previous && previous.customerId !== account.id) {
		return yield* new WebsiteFailure({ cause: "Billing event customer changed" });
	}
	if (previous?.completedOn) {
		return undefined;
	}
	const seen =
		previous ??
		(yield* fromPromise(() =>
			db.query.billingEvent.findMany({
				where: {
					customerId: account.id,
					provider: incoming.provider,
					completedOn: { isNull: true },
				},
			}),
		)).find(({ pending }) =>
			incoming.subscriptionId
				? pending?.subscriptionId === incoming.subscriptionId
				: incoming.orderId && pending?.orderId === incoming.orderId,
		);
	const event = seen?.pending ?? incoming;
	yield* Effect.try({
		try: () => checkCustomer(event, account),
		catch: (cause) => new WebsiteFailure({ cause }),
	});
	if (!event.subscriptionId && !event.orderId) {
		return yield* new WebsiteFailure({ cause: "Missing payment reference" });
	}
	const purchase = yield* fromPromise(() =>
		db.query.customerPurchase.findFirst({
			where: {
				paymentProvider: event.provider,
				...(event.subscriptionId
					? { providerSubscriptionId: event.subscriptionId }
					: { providerOrderId: event.orderId }),
			},
		}),
	);
	if (purchase?.retired) {
		return undefined;
	}
	const stateResult = event.subscriptionId
		? yield* readSubscription(event.provider, event.subscriptionId).pipe(Effect.result)
		: undefined;
	const revoked = latestRevocation(event, incoming);
	const pendingRevocation =
		stateResult?._tag === "Failure" && !purchase && seen?.pending ? revoked : undefined;
	if (
		stateResult?._tag === "Failure" &&
		!pendingRevocation &&
		(!purchase ||
			!revoked ||
			purchase.customerId !== account.id ||
			purchase.cancelledOn ||
			(purchase.providerUpdatedOn && revoked <= purchase.providerUpdatedOn))
	) {
		return yield* stateResult.failure;
	}
	const state = stateResult?._tag === "Success" ? stateResult.success : undefined;
	const fallback = stateResult?._tag === "Failure" ? purchase : undefined;
	const planFor = ({ priceId, productId }: Pick<PaymentEvent, "priceId" | "productId">) =>
		findPaymentPlan(event.provider, paymentEnvironment(event.provider), (_, price) =>
			event.provider === "paddle"
				? !!priceId && price.priceId === priceId
				: !!productId && price.productId === productId && (!priceId || price.priceId === priceId),
		);
	const plan = fallback ?? planFor(state ?? event);
	if (!plan || (event.orderId && state && planFor(event)?.productType !== plan.productType)) {
		return yield* new WebsiteFailure({ cause: "Unrecognized or conflicting purchase plan" });
	}
	if (account.deletingUserId && plan.productType === "cloud") {
		return undefined;
	}
	const values =
		fallback && revoked
			? {
					isTrial: false,
					isSuspended: true,
					cancelledOn: null,
					providerOrderId: null,
					endsOn: fallback.endsOn,
					renewOn: fallback.renewOn,
					providerUpdatedOn: revoked,
					planType: fallback.planType,
					paymentProvider: event.provider,
					productType: fallback.productType,
					providerPriceId: fallback.providerPriceId,
					providerProductId: fallback.providerProductId,
					providerSubscriptionId: fallback.providerSubscriptionId,
				}
			: yield* Effect.try({
					catch: (cause) => new WebsiteFailure({ cause }),
					try: () => purchaseData(event, plan, state, pendingRevocation),
				});
	if (
		purchase &&
		(purchase.customerId !== account.id || purchase.productType !== plan.productType)
	) {
		return yield* new WebsiteFailure({
			cause: "Provider reference belongs to a different purchase",
		});
	}
	if (!purchase && !event.orderId) {
		return yield* new WebsiteFailure({ cause: "Subscription has no linked purchase" });
	}
	if (
		purchase &&
		(!values.providerUpdatedOn ||
			(purchase.providerUpdatedOn && values.providerUpdatedOn < purchase.providerUpdatedOn))
	) {
		return undefined;
	}
	if (
		!seen &&
		purchase &&
		state &&
		purchase.providerUpdatedOn?.getTime() === state.updatedOn.getTime() &&
		purchase.renewOn?.getTime() === values.renewOn?.getTime() &&
		purchase.endsOn?.getTime() === values.endsOn?.getTime() &&
		purchase.isTrial === values.isTrial &&
		purchase.isSuspended === values.isSuspended &&
		purchase.providerPriceId === values.providerPriceId &&
		Boolean(purchase.cancelledOn) === Boolean(values.cancelledOn)
	) {
		return undefined;
	}
	const active = yield* fromPromise(() =>
		db.query.customerPurchase.findFirst({
			where: {
				customerId: account.id,
				productType: plan.productType,
				cancelledOn: { isNull: true },
			},
		}),
	);
	if (active && active.id !== purchase?.id) {
		if (values.cancelledOn && purchase?.cancelledOn) {
			return undefined;
		}
		return yield* new WebsiteFailure({ cause: "Another purchase is active for this product" });
	}
	const enabled = !values.cancelledOn && !values.isSuspended;
	if (!purchase && !seen && !enabled) {
		return undefined;
	}
	const record = seen ?? (yield* recordEvent(event, account.id, plan.productType));
	const now = yield* DateTime.nowAsDate;
	const { planType, productType } = plan;
	const renewOn = values.renewOn ? dayjs(values.renewOn) : null;
	if (purchase) {
		if (
			seen ||
			enabled !== (!purchase.cancelledOn && !purchase.isSuspended) ||
			(productType === "self_hosted" &&
				enabled &&
				purchase.renewOn?.getTime() !== values.renewOn?.getTime())
		) {
			yield* setPurchaseAccess(account, productType, enabled, renewOn);
		}
	} else if (!enabled) {
		const requestId = productType === "cloud" ? record.provisioningRequestId : null;
		if (requestId) {
			const { userId } = yield* revokeProvisioning({
				requestId,
				ownerId: account.id,
				disposition: values.isSuspended ? "suspend" : "cancel",
			});
			yield* updateCloudUserLink(account, userId);
		} else {
			yield* setPurchaseAccess(account, productType, false, renewOn);
		}
		if (values.isSuspended) {
			return undefined;
		}
	} else if (!record.notifiedOn) {
		const notice =
			record.notice && productType === "self_hosted"
				? yield* openNotice(record.notice)
				: yield* prepareNotice(account, event, record, renewOn);
		const element = PurchaseCompleteEmail({
			planType,
			details: notice,
			renewOn:
				renewOn && !values.endsOn ? formatLongDate(formatDateToNaiveDate(renewOn)) : undefined,
		});
		if (!element) {
			return yield* new WebsiteFailure({ cause: "Purchase confirmation email is missing" });
		}
		yield* sendEmail({
			element,
			recipient: account.email,
			subject: PurchaseCompleteEmail.subject(notice.kind),
		});
		const notifiedOn = yield* DateTime.nowAsDate;
		yield* fromPromise(() =>
			db.update(billingEvent).set({ notifiedOn, notice: null }).where(eventFilter(event)),
		);
	}
	yield* transact((tx) =>
		Effect.gen(function* () {
			if (purchase) {
				yield* fromPromise(() =>
					tx
						.update(customerPurchase)
						.set({ ...values, updatedOn: now })
						.where(eq(customerPurchase.id, purchase.id)),
				);
			} else if (enabled) {
				yield* fromPromise(() =>
					tx.insert(customerPurchase).values({ ...values, customerId: account.id }),
				);
			}
			const checkoutId = event.checkoutId;
			if (checkoutId) {
				yield* fromPromise(() =>
					tx
						.delete(checkoutSession)
						.where(
							and(
								eq(checkoutSession.id, checkoutId),
								eq(checkoutSession.customerId, account.id),
								eq(checkoutSession.provider, event.provider),
								eq(checkoutSession.productType, productType),
							),
						),
				);
			}
			yield* completeEvent(tx, event, now);
		}),
	);
	if (purchase && values.cancelledOn) {
		revokeCancellation(purchase.id);
	}
	if (event.orderId) {
		revokePurchaseInProgress(account.id, productType);
	}
	return undefined;
});

const updateCloudUserLink = Effect.fn(function* (account: Customer, userId: null | string) {
	if (account.ryotUserId === userId) {
		return undefined;
	}
	const linked = yield* fromPromise(() =>
		getDb()
			.update(customer)
			.set({ ryotUserId: userId })
			.where(
				and(
					eq(customer.id, account.id),
					account.ryotUserId === null
						? isNull(customer.ryotUserId)
						: eq(customer.ryotUserId, account.ryotUserId),
					isNull(customer.deletingUserId),
				),
			)
			.returning({ id: customer.id }),
	);
	if (linked.length !== 1) {
		return yield* new WebsiteFailure({
			cause: "Cloud account ownership changed during enrollment",
		});
	}
	return undefined;
});

const prepareNotice = Effect.fn(function* (
	account: Customer,
	event: PaymentEvent,
	record: typeof billingEvent.$inferSelect,
	renewOn: null | Dayjs,
) {
	const db = getDb();
	if (record.productType === "cloud") {
		if (account.ryotUserId) {
			yield* setPurchaseAccess(account, "cloud", true);
			return yield* cloudPurchaseNotice(account, account.ryotUserId);
		}
		const checkpoints = record.provisioningRequestId
			? []
			: yield* fromPromise(() =>
					db
						.update(billingEvent)
						.set({ provisioningRequestId: sql`gen_random_uuid()` })
						.where(
							and(
								eventFilter(event),
								eq(billingEvent.customerId, account.id),
								isNull(billingEvent.provisioningRequestId),
							),
						)
						.returning({ requestId: billingEvent.provisioningRequestId }),
				);
		const requestId = record.provisioningRequestId ?? checkpoints.at(0)?.requestId;
		if (!requestId) {
			return yield* new WebsiteFailure({ cause: "Could not checkpoint Cloud enrollment" });
		}
		const userId = yield* provisionCloudUser(account, requestId);
		yield* updateCloudUserLink(account, userId);
		return yield* cloudPurchaseNotice(account, userId);
	}

	const issued = account.proKeyHash || account.unkeyKeyId ? undefined : yield* issueProKey;
	if (account.unkeyKeyId) {
		yield* updateKeyAccess(account.unkeyKeyId, true, renewOn);
	}

	const details = {
		kind: "self_hosted",
		key: issued?.key ?? "API key reactivated with new expiry",
	} as const;
	const notice = yield* sealNotice(details);
	yield* transact((tx) =>
		Effect.gen(function* () {
			if (issued) {
				yield* fromPromise(() =>
					tx.update(customer).set({ proKeyHash: issued.hash }).where(eq(customer.id, account.id)),
				);
			}
			yield* fromPromise(() => tx.update(billingEvent).set({ notice }).where(eventFilter(event)));
		}),
	);
	return details;
});

export const processPaymentEvent = Effect.fn(function* (event: PaymentEvent) {
	const account = yield* findCustomer(event);
	if (!account) {
		return yield* new WebsiteFailure({ cause: "Unknown billing customer" });
	}

	return yield* withCustomerLock(
		account.id,
		Effect.gen(function* () {
			const fresh = yield* fromPromise(() =>
				getDb().query.customer.findFirst({ where: { id: account.id } }),
			);
			if (!fresh) {
				return yield* new WebsiteFailure({ cause: "Billing customer no longer exists" });
			}
			return yield* processEvent(fresh, event);
		}),
	);
});
