import { expect } from "bun:test";

import PurchaseCompleteEmail from "@ryot-io/email-templates/emails/purchase-complete";
import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { webRequest } from "@ryot-io/testing/web-request";
import { DateTime, Effect } from "effect";

import { getActivePaymentCatalog } from "../../../app/features/billing/catalog";
import { signInThroughWebsite, startWebsite } from "../support/harness";
import { deliverPaddleEvent, deliverPolarEvent } from "../support/payments";
import { websiteTest } from "../support/test";

websiteTest((test) => {
	test.effect(
		"requires a billing reference for open purchases while preserving closed history",
		() =>
			Effect.gen(function* () {
				const site = yield* startWebsite();
				const email = `${yield* randomUuid}@ryot.test`;
				yield* signInThroughWebsite(site, email);
				const customerId = yield* site.customerIdFor(email);
				const purchase = { customerId, planType: "monthly", productType: "cloud" } as const;
				yield* site.insertPurchase({ ...purchase, cancelledOn: yield* DateTime.nowAsDate });
				yield* Effect.flip(site.insertPurchase(purchase));
				expect(yield* site.purchasesFor(customerId)).toHaveLength(1);
			}),
		testTimeout,
	);

	test.effect(
		"manual Pro grants allow one reusable Cloud checkout on either provider",
		() =>
			Effect.gen(function* () {
				for (const provider of ["paddle", "polar"] as const) {
					const polar = provider === "polar";
					const site = yield* startWebsite({ polar });
					const email = `${yield* randomUuid}@ryot.test`;
					const cookie = yield* signInThroughWebsite(site, email);
					const customerId = yield* site.customerIdFor(email);
					yield* site.giveProGrant(customerId);
					const checkout = (product: string) => {
						const priceId = getActivePaymentCatalog(provider, "sandbox")
							.find((p) => p.type === product)
							?.prices.find((price) => price.name === "monthly")?.priceId;
						if (!priceId) {
							throw new Error("Expected checkout price");
						}
						return webRequest(
							new URL("/me?intent=" + (polar ? "checkoutPolar" : "checkoutPaddle"), site.origin),
							{
								method: "POST",
								redirect: "manual",
								headers: { Cookie: cookie },
								body: new URLSearchParams({ priceId }),
							},
						);
					};
					expect((yield* checkout("self_hosted")).status).toBe(409);
					const attempts = yield* Effect.all([checkout("cloud"), checkout("cloud")], {
						concurrency: "unbounded",
					});
					expect(attempts.map((r) => r.status)).toEqual(polar ? [302, 302] : [200, 200]);
					expect(
						site.subscriptions.requests.filter(
							(r) => r.path === (polar ? "/v1/checkouts/" : "/transactions"),
						),
					).toHaveLength(1);
					expect((yield* site.customerFor(customerId)).unkeyKeyId).toBe("key_manual");
				}
			}),
		testTimeout,
	);

	test.effect(
		"targets the linked subscription, rejects conflicting sales and ignores stale provider state",
		() =>
			Effect.gen(function* () {
				const site = yield* startWebsite();
				for (const deliver of [deliverPaddleEvent, deliverPolarEvent]) {
					const email = `${yield* randomUuid}@ryot.test`;
					const cookie = yield* signInThroughWebsite(site, email);
					const customerId = yield* site.customerIdFor(email);
					const subscriptionId = yield* randomUuid;
					const delivery = { customerId, subscriptionId, providerCustomerId: yield* randomUuid };
					const periodEnd = "2030-02-10T09:30:00.000Z";
					const early = "2027-01-01T00:00:00.000Z";
					const latest = "2027-02-01T00:00:00.000Z";
					expect(
						(yield* deliver(site.origin, { ...delivery, owner: yield* randomUuid })).status,
					).toBe(503);
					expect(yield* site.purchasesFor(customerId)).toHaveLength(0);
					expect(
						(yield* deliver(site.origin, {
							...delivery,
							periodEnd,
							updatedOn: early,
							status: "trialing",
						})).status,
					).toBe(200);
					const [purchase] = yield* site.purchasesFor(customerId);
					expect(purchase).toMatchObject({
						isTrial: true,
						providerOrderId: null,
						providerSubscriptionId: subscriptionId,
						renewOn: DateTime.toDateUtc(DateTime.makeUnsafe(periodEnd)),
					});
					expect(
						(yield* deliver(site.origin, { ...delivery, subscriptionId: yield* randomUuid }))
							.status,
					).toBe(503);
					expect(
						(yield* deliver(site.origin, {
							...delivery,
							kind: "cancelled",
							subscriptionId: yield* randomUuid,
						})).status,
					).toBe(503);
					expect(yield* site.purchasesFor(customerId)).toEqual([purchase]);
					if (deliver === deliverPolarEvent) {
						expect(
							(yield* deliver(site.origin, {
								...delivery,
								kind: "cancelled",
								status: "trial_ended",
								updatedOn: "2027-01-10T00:00:00Z",
							})).status,
						).toBe(200);
						expect(yield* site.purchasesFor(customerId)).toMatchObject([
							{ isTrial: false, id: purchase.id, isSuspended: true, cancelledOn: null },
						]);
						expect(
							(yield* webRequest(new URL("/me?intent=regenerateProKey", site.origin), {
								method: "POST",
								headers: { Cookie: cookie },
							})).status,
						).toBe(409);
					}
					const cancel = (id: string) =>
						webRequest(new URL(`/me?intent=cancelSubscription&purchase=${id}`, site.origin), {
							method: "POST",
							headers: { Cookie: cookie },
						});
					expect((yield* cancel(yield* randomUuid)).status).toBe(400);
					expect((yield* cancel(purchase.id)).status).toBe(200);
					expect(site.subscriptions.requests.at(-1)?.path).toBe(
						deliver === deliverPaddleEvent
							? `/subscriptions/${subscriptionId}/cancel`
							: `/v1/subscriptions/${subscriptionId}`,
					);
					expect(
						(yield* deliver(site.origin, { ...delivery, kind: "cancelled", updatedOn: latest }))
							.status,
					).toBe(200);
					expect((yield* deliver(site.origin, { ...delivery, updatedOn: early })).status).toBe(200);
					expect((yield* site.purchasesFor(customerId))[0].cancelledOn).toEqual(
						DateTime.toDateUtc(DateTime.makeUnsafe(latest)),
					);
					expect(
						(yield* deliver(site.origin, {
							...delivery,
							periodEnd,
							kind: "resumed",
							cancelAtEnd: true,
							updatedOn: "2027-03-01T00:00:00Z",
						})).status,
					).toBe(200);
					expect((yield* site.purchasesFor(customerId))[0]).toMatchObject({
						id: purchase.id,
						cancelledOn: null,
						endsOn: DateTime.toDateUtc(DateTime.makeUnsafe(periodEnd)),
					});
					expect((yield* cancel(purchase.id)).status).toBe(409);
				}
			}),
		testTimeout,
	);
	test.effect(
		"retries failed fulfillment and ignores purchase replay for Paddle and Polar",
		() =>
			Effect.gen(function* () {
				const website = yield* startWebsite();
				for (const deliver of [deliverPaddleEvent, deliverPolarEvent]) {
					const email = `${yield* randomUuid}@ryot.test`;
					const cookie = yield* signInThroughWebsite(website, email);
					const customerId = yield* website.customerIdFor(email);
					const delivery = {
						customerId,
						eventId: yield* randomUuid,
						providerCustomerId: yield* randomUuid,
					};
					const purchaseEmails = () =>
						website.inbox.messages.filter(
							(msg) =>
								msg.subject === PurchaseCompleteEmail.subject("self_hosted") &&
								msg.text?.includes("Your key is"),
						);
					const initialEmails = purchaseEmails().length;
					expect(
						(yield* deliver(website.origin, { ...delivery, invalidSignature: true })).status,
					).toBe(401);
					expect((yield* website.customerFor(customerId)).proKeyHash).toBeNull();

					const renewalDelivery = {
						...delivery,
						plan: "yearly" as const,
						eventId: yield* randomUuid,
					};
					website.inbox.rejectNextDelivery();
					expect((yield* deliver(website.origin, delivery)).status).toBe(503);
					const { proKeyHash } = yield* website.customerFor(customerId);
					expect(proKeyHash).not.toBeNull();
					expect(purchaseEmails()).toHaveLength(initialEmails);
					expect((yield* deliver(website.origin, renewalDelivery)).status).toBe(200);
					expect((yield* deliver(website.origin, delivery)).status).toBe(200);
					expect((yield* deliver(website.origin, delivery)).status).toBe(200);
					expect((yield* website.customerFor(customerId)).proKeyHash).toBe(proKeyHash);
					expect(purchaseEmails()).toHaveLength(initialEmails + 1);
					expect(yield* website.purchasesFor(customerId)).toMatchObject([
						{ planType: "yearly", productType: "self_hosted" },
					]);

					const page = yield* webRequest(new URL("/me", website.origin), {
						headers: { Cookie: cookie },
					});
					const accountPage = yield* Effect.promise(() => page.text());
					expect(accountPage).toContain("Self-hosted");
					expect(accountPage).not.toContain("Choose a plan");

					const renewal = yield* deliver(website.origin, renewalDelivery);
					expect(renewal.status).toBe(200);
					expect((yield* website.customerFor(customerId)).proKeyHash).toBe(proKeyHash);
					expect(purchaseEmails()).toHaveLength(initialEmails + 1);
					expect(yield* website.purchasesFor(customerId)).toMatchObject([
						{ planType: "yearly", productType: "self_hosted" },
					]);

					const cancelled = yield* deliver(website.origin, {
						...delivery,
						kind: "cancelled",
						eventId: yield* randomUuid,
					});
					expect(cancelled.status).toBe(200);
					const afterCancellation = yield* webRequest(new URL("/me", website.origin), {
						headers: { Cookie: cookie },
					});
					expect(yield* Effect.promise(() => afterCancellation.text())).toContain("Choose a plan");
				}
				expect(website.unkey.requests).toHaveLength(0);
			}),
		testTimeout,
	);
});
