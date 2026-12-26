import { InstanceAdminNotFound } from "@ryot-io/instance-contract/account-admin";
import { UserId } from "@ryot-io/instance-contract/user";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { DateTime, Effect, Schedule } from "effect";

import {
	billingEvent,
	checkoutSession,
	contactSubmission,
	customer,
	customerPurchase,
	deletionNotice,
	ticket,
} from "~/drizzle/schema.server";
import { cancelSubscription } from "~/features/billing/checkout.server";
import { withCustomerLock } from "~/features/billing/customer-lock.server";
import { getDb } from "~/server/config.server";
import { fromPromise } from "~/server/effect.server";
import { deleteUser, deletionStatus, resolveDeletionTicket } from "~/server/instance-admin.server";
import { sendEmail } from "~/server/mail.server";
import { openValue, sealValue } from "~/server/sealed-value.server";
import { transact } from "~/server/transaction.server";

import { getCustomerFromCookie } from "./session.server";

const resume = Effect.fn(function* (id: string) {
	const db = getDb();
	const account = yield* fromPromise(() => db.query.customer.findFirst({ where: { id } }));
	if (!account?.deletingUserId || account.ryotUserId !== account.deletingUserId) {
		return;
	}
	const userId = UserId.make(account.deletingUserId);
	const target = and(
		eq(customer.id, id),
		eq(customer.ryotUserId, userId),
		eq(customer.deletingUserId, userId),
	);
	const operationId = account.deletionOperation;
	let status = operationId ? (yield* deletionStatus(operationId)).status : null;
	if (status === null || status === "failed") {
		const request = yield* deleteUser(userId).pipe(
			Effect.catchIf(
				(error) => error.cause instanceof InstanceAdminNotFound,
				() =>
					Effect.logError(
						"Cloud deletion requires manual reconciliation. No account or completed deletion found",
						{ operationId, customerId: id },
					).pipe(Effect.as(null)),
			),
		);
		if (request) {
			const deletionOperation = request.operationId;
			yield* fromPromise(() => db.update(customer).set({ deletionOperation }).where(target));
			status = (yield* deletionStatus(deletionOperation)).status;
		}
	}
	const purchases = yield* fromPromise(() =>
		db.query.customerPurchase.findMany({ where: { customerId: id } }),
	);
	if (!account.deletionCancelled) {
		const active = purchases.find((p) => p.productType === "cloud" && !p.cancelledOn);
		if (active?.providerSubscriptionId) {
			yield* cancelSubscription(account, active);
		}
		yield* fromPromise(() => db.update(customer).set({ deletionCancelled: true }).where(target));
	}
	if (status !== "completed") {
		return;
	}
	const shared = purchases.some((p) => p.productType === "self_hosted");
	const now = yield* DateTime.nowAsDate;
	const cloud = and(eq(customerPurchase.customerId, id), eq(customerPurchase.productType, "cloud"));
	const recipient = yield* sealValue(account.email);
	yield* transact((tx) =>
		Effect.gen(function* () {
			yield* fromPromise(() => tx.update(customerPurchase).set({ retired: true }).where(cloud));
			yield* fromPromise(() =>
				tx
					.update(customerPurchase)
					.set({ cancelledOn: now })
					.where(and(cloud, isNull(customerPurchase.cancelledOn))),
			);
			yield* fromPromise(() =>
				tx
					.delete(checkoutSession)
					.where(and(eq(checkoutSession.customerId, id), eq(checkoutSession.productType, "cloud"))),
			);
			yield* fromPromise(() =>
				tx
					.update(billingEvent)
					.set({ notice: null, pending: null, completedOn: now })
					.where(
						and(
							eq(billingEvent.customerId, id),
							eq(billingEvent.productType, "cloud"),
							isNull(billingEvent.completedOn),
						),
					),
			);
			yield* fromPromise(() =>
				tx
					.delete(ticket)
					.where(
						and(eq(ticket.customerId, id), shared ? eq(ticket.productType, "cloud") : undefined),
					),
			);
			yield* fromPromise(() =>
				tx.delete(contactSubmission).where(eq(contactSubmission.email, account.email)),
			);
			yield* fromPromise(() => tx.insert(deletionNotice).values({ recipient }));
			yield* fromPromise(() =>
				tx
					.update(customer)
					.set({
						ryotUserId: null,
						deletingUserId: null,
						deletionOperation: null,
						deletionCancelled: false,
						...(shared
							? {}
							: {
									oidcIssuerId: null,
									polarCustomerId: null,
									paddleCustomerId: null,
									email: id + "@deleted.invalid",
								}),
					})
					.where(target),
			);
		}),
	);
});

const deliverNotices = Effect.gen(function* () {
	const db = getDb();
	yield* fromPromise(() =>
		db.delete(deletionNotice).where(sql`created_on <= now() - interval '24 hours'`),
	);
	const notices = yield* fromPromise(() => db.select().from(deletionNotice));
	for (const notice of notices) {
		yield* Effect.gen(function* () {
			const recipient = yield* openValue(notice.recipient);
			yield* sendEmail({
				recipient,
				subject: "Your Ryot Cloud account has been deleted",
				element: (
					<p>
						Your Ryot Cloud account and its live data have been deleted. Your Cloud plan has ended.
						Any self-hosted purchases are unchanged.
					</p>
				),
			});
			yield* fromPromise(() => db.delete(deletionNotice).where(eq(deletionNotice.id, notice.id)));
		}).pipe(
			Effect.timeout("15 seconds"),
			Effect.catchCause(() => Effect.logWarning("Cloud deletion email will be retried")),
		);
	}
});

const retry = (id: string) =>
	resume(id).pipe(
		Effect.catchCause(() => Effect.logError("Cloud deletion will be retried", { id })),
	);
const resumeRequests = Effect.gen(function* () {
	const rows = yield* fromPromise(() =>
		getDb().select({ id: customer.id }).from(customer).where(isNotNull(customer.deletingUserId)),
	);
	for (const { id } of rows) {
		yield* withCustomerLock(id, retry(id));
	}
}).pipe(Effect.catchCause(() => Effect.logError("Could not check Cloud deletion requests")));

export const startDeletions = Effect.gen(function* () {
	yield* resumeRequests;
	yield* deliverNotices.pipe(
		Effect.catchCause(() => Effect.logError("Could not check Cloud deletion emails")),
		Effect.repeat(Schedule.spaced("30 seconds")),
		Effect.forkChild,
	);
	return yield* resumeRequests.pipe(Effect.delay("30 seconds"), Effect.forever);
}).pipe(Effect.forkDetach);

export const deletionPage = Effect.fn(function* (request: Request) {
	const url = new URL(request.url);
	const handoff = url.searchParams.get("ticket");
	const path =
		"/delete-account" + (handoff === null ? "" : "?ticket=" + encodeURIComponent(handoff));
	const account = yield* getCustomerFromCookie(request, path);
	if (!account) {
		return { path, state: "login" } as const;
	}
	if (
		!account.ryotUserId ||
		(handoff !== null &&
			(!handoff || (yield* resolveDeletionTicket(handoff)).userId !== account.ryotUserId))
	) {
		return { path, state: "mismatch" } as const;
	}
	if (account.deletingUserId) {
		return { state: "pending" } as const;
	}
	const proof = sha256Hex(
		["delete", account.id, account.ryotUserId, path, request.headers.get("cookie")].join("\0"),
	);
	if (request.method === "GET") {
		return { proof, state: "confirm", email: account.email } as const;
	}
	const form = yield* fromPromise(() => request.formData());
	if (
		request.method !== "POST" ||
		form.get("confirm") !== "delete" ||
		form.get("proof") !== proof
	) {
		return { state: "invalid" } as const;
	}
	const deletingUserId = account.ryotUserId;
	const accepted = yield* withCustomerLock(
		account.id,
		Effect.gen(function* () {
			const rows = yield* fromPromise(() =>
				getDb()
					.update(customer)
					.set({ deletingUserId })
					.where(
						and(
							eq(customer.id, account.id),
							eq(customer.ryotUserId, deletingUserId),
							isNull(customer.deletingUserId),
						),
					)
					.returning({ id: customer.id }),
			);
			if (!rows.length) {
				return false;
			}
			yield* retry(account.id);
			return true;
		}),
	);
	return accepted ? ({ state: "pending" } as const) : ({ state: "invalid" } as const);
});
