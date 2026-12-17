import { instanceAdminUsersRecipe } from "@ryot-io/ryotql-recipes/instance-admin";
import { randomUuid } from "@ryot-io/testing/random";
import { webRequest } from "@ryot-io/testing/web-request";
import { readProKey, signInThroughWebsite, startWebsite } from "@ryot-io/website/test-harness";
import { deliverPaddleEvent, deliverPolarEvent } from "@ryot-io/website/test-payments";
import { Effect } from "effect";

import {
	createTestAuthClient,
	executeAdminRyotQLRecipe,
	signInWithPassword,
} from "~/fixtures/kernel";
import { assert, expect, it } from "~/support/effect-test";
import { getAdminAccessToken, getFrontendUrl } from "~/support/harness-target";

const extractUrl = (text: string | undefined) =>
	text?.match(/https?:[^\s)]+\/reset-password\?token=[\w-]+/)?.[0];

it.live("cancelling a Cloud order after failed email disables the provisioned user", () =>
	Effect.gen(function* () {
		const site = yield* startWebsite({
			instance: { origin: getFrontendUrl(), adminToken: getAdminAccessToken() },
		});
		const email = `interrupted-${yield* randomUuid}@ryot.test`;
		yield* signInThroughWebsite(site, email);
		const customerId = yield* site.customerIdFor(email);
		const sale = {
			customerId,
			product: "cloud" as const,
			subscriptionId: yield* randomUuid,
			providerCustomerId: yield* randomUuid,
		};
		const eventId = yield* randomUuid;
		site.inbox.rejectNextDelivery();
		expect((yield* deliverPaddleEvent(site.origin, { ...sale, eventId })).status).toBe(503);
		const { ryotUserId } = yield* site.customerFor(customerId);
		assert(ryotUserId, "Expected a provisioned Cloud user");
		expect((yield* deliverPaddleEvent(site.origin, { ...sale, kind: "cancelled" })).status).toBe(
			200,
		);
		const users = yield* executeAdminRyotQLRecipe(
			instanceAdminUsersRecipe,
			{ search: email },
			undefined,
			{ pages: { users: { limit: 1 } } },
		);
		assert(users.items[0], "Expected the Cloud account to remain on the instance");
		expect(ryotUserId).toBe(users.items[0].id);
		expect(typeof users.items[0].disabledAt).toBe("string");
		expect(yield* site.purchasesFor(customerId)).toHaveLength(0);
		expect(yield* site.completedEvent(eventId)).toMatchObject({ notice: null, pending: null });
		expect(site.inbox.messages.some((message) => message.subject === "Your Ryot Cloud plan")).toBe(
			false,
		);
	}),
);

it.live("provisions a Cloud purchase and lets the customer sign into the instance", () =>
	Effect.gen(function* () {
		const website = yield* startWebsite({
			instance: { origin: getFrontendUrl(), adminToken: getAdminAccessToken() },
		});
		const email = `cloud-purchase-${yield* randomUuid}@ryot.test`;
		const cookie = yield* signInThroughWebsite(website, email);
		const delivery = {
			product: "cloud" as const,
			eventId: yield* randomUuid,
			providerCustomerId: yield* randomUuid,
			customerId: yield* website.customerIdFor(email),
		};
		website.inbox.rejectNextDelivery();
		expect((yield* deliverPaddleEvent(website.origin, delivery)).status).toBe(503);
		expect((yield* deliverPaddleEvent(website.origin, delivery)).status).toBe(200);
		expect((yield* deliverPaddleEvent(website.origin, delivery)).status).toBe(200);
		const message = yield* website.inbox.findMessage(email, "Your Ryot Cloud plan");
		const resetUrl = extractUrl(message.text);
		const original = extractUrl(website.inbox.rejected[0]?.text);
		assert(original, "Expected a reset link in the failed email");
		expect(resetUrl).not.toBe(original);
		assert(resetUrl, "Expected an instance password reset link in the purchase email");
		const token = new URL(resetUrl).searchParams.get("token");
		assert(token, "Expected a reset token");
		const password = "cloud-purchase-password-123!";
		const { error } = yield* Effect.promise(() =>
			createTestAuthClient().resetPassword({ token, newPassword: password }),
		);
		expect(error).toBeNull();
		const signIn = yield* signInWithPassword(email, password);
		expect(signIn.error).toBeNull();
		assert(signIn.token, "Expected an authenticated instance session");
		const pro = {
			plan: "lifetime" as const,
			orderId: yield* randomUuid,
			customerId: delivery.customerId,
			product: "self_hosted" as const,
			providerCustomerId: yield* randomUuid,
		};
		expect((yield* deliverPolarEvent(website.origin, pro)).status).toBe(200);
		const proKey = yield* readProKey(website.inbox, email, "Your Ryot Pro purchase");
		const [keyPurchase, cloud] = yield* website.purchasesFor(delivery.customerId);
		assert(keyPurchase && cloud, "Expected both website purchases");
		expect(keyPurchase.providerOrderId).toBe(pro.orderId);
		assert(cloud.providerSubscriptionId, "Expected a Cloud subscription");
		const account = yield* webRequest(new URL("/me", website.origin), {
			headers: { Cookie: cookie },
		});
		const html = yield* Effect.promise(() => account.text());
		expect(html).toContain("Ryot Cloud");
		expect(html).toContain("Lifetime");
		expect(html).not.toContain("Choose monthly");
		const cancel = (id: string) =>
			webRequest(new URL(`/me?intent=cancelSubscription&purchase=${id}`, website.origin), {
				method: "POST",
				headers: { Cookie: cookie },
			});
		expect((yield* cancel(keyPurchase.id)).status).toBe(400);
		expect((yield* cancel(cloud.id)).status).toBe(200);
		expect(website.subscriptions.requests.at(-1)?.path).toBe(
			`/subscriptions/${cloud.providerSubscriptionId}/cancel`,
		);
		expect(
			(yield* deliverPaddleEvent(website.origin, {
				...delivery,
				kind: "cancelled",
				eventId: yield* randomUuid,
			})).status,
		).toBe(200);
		expect((yield* signInWithPassword(email, password)).error).not.toBeNull();
		const verification = yield* webRequest(new URL("/api/pro-key/verify", website.origin), {
			method: "POST",
			headers: { Authorization: `Bearer ${proKey}` },
		});
		expect(yield* Effect.promise((): Promise<unknown> => verification.json())).toEqual({
			valid: true,
		});
		expect((yield* website.purchasesFor(delivery.customerId))[0]).toEqual(keyPurchase);
		expect(
			(yield* deliverPaddleEvent(website.origin, {
				...delivery,
				kind: "resumed",
				eventId: yield* randomUuid,
			})).status,
		).toBe(200);
		expect((yield* signInWithPassword(email, password)).error).toBeNull();
		expect((yield* website.purchasesFor(delivery.customerId))[0]).toEqual(keyPurchase);
	}),
);

it.live("keeps Cloud access while Pro fulfillment retries and cancels on the same provider", () =>
	Effect.gen(function* () {
		const site = yield* startWebsite({
			instance: { origin: getFrontendUrl(), adminToken: getAdminAccessToken() },
		});
		for (const deliver of [deliverPaddleEvent, deliverPolarEvent]) {
			const email = `billing-${yield* randomUuid}@ryot.test`;
			const cookie = yield* signInThroughWebsite(site, email);
			const customerId = yield* site.customerIdFor(email);
			const owner = { customerId, providerCustomerId: yield* randomUuid };
			const pro = { ...owner, eventId: yield* randomUuid, subscriptionId: yield* randomUuid };
			const cloud = { ...owner, product: "cloud" as const, subscriptionId: yield* randomUuid };
			site.inbox.rejectNextDelivery();
			expect((yield* deliver(site.origin, pro)).status).toBe(503);
			expect((yield* deliver(site.origin, cloud)).status).toBe(200);
			const [cloudPurchase] = yield* site.purchasesFor(customerId);
			assert(cloudPurchase, "Expected an active Cloud purchase");
			expect(cloudPurchase.providerSubscriptionId).toBe(cloud.subscriptionId);
			expect((yield* deliver(site.origin, pro)).status).toBe(200);
			const [proPurchase] = yield* site.purchasesFor(customerId);
			assert(proPurchase, "Expected a Pro purchase after retry");
			expect(proPurchase.providerSubscriptionId).toBe(pro.subscriptionId);
			const result = yield* webRequest(
				new URL(`/me?intent=cancelSubscription&purchase=${proPurchase.id}`, site.origin),
				{ method: "POST", headers: { Cookie: cookie } },
			);
			expect(result.status).toBe(200);
			expect(site.subscriptions.requests.at(-1)?.path).toBe(
				deliver === deliverPaddleEvent
					? `/subscriptions/${pro.subscriptionId}/cancel`
					: `/v1/subscriptions/${pro.subscriptionId}`,
			);
			expect(
				(yield* deliver(site.origin, { ...pro, kind: "cancelled", eventId: yield* randomUuid }))
					.status,
			).toBe(200);
			const [cancelled, active] = yield* site.purchasesFor(customerId);
			assert(cancelled, "Expected a canceled Pro purchase");
			expect(cancelled.cancelledOn).not.toBeNull();
			expect(active).toEqual(cloudPurchase);
			const message = yield* site.inbox.findMessage(email, "Your Ryot Cloud plan");
			const token = message.text?.match(/reset-password\?token=([\w-]+)/)?.[1];
			assert(token, "Expected a reset token");
			const password = "cloud-still-active-123!";
			const { error } = yield* Effect.promise(() =>
				createTestAuthClient().resetPassword({ token, newPassword: password }),
			);
			expect(error).toBeNull();
			expect((yield* signInWithPassword(email, password)).error).toBeNull();
		}
	}),
);
