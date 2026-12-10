import { expect } from "bun:test";

import PurchaseCompleteEmail from "@ryot-io/email-templates/emails/purchase-complete";
import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { webRequest } from "@ryot-io/testing/web-request";
import { Effect } from "effect";

import { signInThroughWebsite, startWebsite } from "../support/harness";
import { deliverPaddleEvent, deliverPolarEvent } from "../support/payments";
import { websiteTest } from "../support/test";

websiteTest((test) => {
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
					expect((yield* deliver(website.origin, renewalDelivery)).status).toBe(503);
					expect((yield* deliver(website.origin, delivery)).status).toBe(200);
					expect((yield* deliver(website.origin, delivery)).status).toBe(200);
					expect((yield* website.customerFor(customerId)).proKeyHash).toBe(proKeyHash);
					expect(purchaseEmails()).toHaveLength(initialEmails + 1);
					expect(yield* website.purchasesFor(customerId)).toMatchObject([
						{ planType: "monthly", productType: "self_hosted" },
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
