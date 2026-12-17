import { instanceAdminUsersRecipe } from "@ryot-io/ryotql-recipes/instance-admin";
import { randomUuid } from "@ryot-io/testing/random";
import { webRequest } from "@ryot-io/testing/web-request";
import { readProKey, signInThroughWebsite, startWebsite } from "@ryot-io/website/test-harness";
import {
	deliverPaddleEvent,
	deliverPolarEvent,
	recordSubscription,
} from "@ryot-io/website/test-payments";
import { Effect, Schedule } from "effect";

import {
	createAuthenticatedClient,
	createTestAuthClient,
	executeAdminRyotQLRecipe,
	signInWithPassword,
} from "~/fixtures/kernel";
import { assert, expect, it } from "~/support/effect-test";
import { getAdminAccessToken, getFrontendUrl } from "~/support/harness-target";
import { startIsolatedApiServer } from "~/support/isolated-harness";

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

it.live(
	"requires a new website sign-in and retires only the confirmed Cloud subscription",
	() =>
		Effect.gen(function* () {
			const site = yield* startWebsite({
				instance: { origin: getFrontendUrl(), adminToken: getAdminAccessToken() },
			});
			const email = `deletion-${yield* randomUuid}@ryot.test`;
			const cookie = yield* signInThroughWebsite(site, email);
			const customerId = yield* site.customerIdFor(email);
			const providerCustomerId = yield* randomUuid;
			const cloud = {
				customerId,
				providerCustomerId,
				product: "cloud" as const,
				subscriptionId: yield* randomUuid,
			};
			expect((yield* deliverPaddleEvent(site.origin, cloud)).status).toBe(200);
			const pro = {
				customerId,
				providerCustomerId,
				plan: "lifetime" as const,
				orderId: yield* randomUuid,
				product: "self_hosted" as const,
			};
			expect((yield* deliverPaddleEvent(site.origin, pro)).status).toBe(200);
			const key = yield* readProKey(site.inbox, email, "Your Ryot Pro purchase");
			const url = new URL("/delete-account", site.origin);
			for (const productType of ["cloud", "self_hosted", "general"]) {
				const result = yield* webRequest(new URL("/support?index", site.origin), {
					method: "POST",
					redirect: "manual",
					headers: { Cookie: cookie },
					body: new URLSearchParams({
						productType,
						body: "Support request",
						subject: "Issue for " + productType,
					}),
				});
				expect(result.status).toBe(302);
			}
			const page = (session: string) =>
				webRequest(url, { headers: { Cookie: session } }).pipe(
					Effect.flatMap((response) => Effect.promise(() => response.text())),
				);
			expect(yield* page(cookie)).toContain("Sign in again to continue");
			const wrong = yield* signInThroughWebsite(
				site,
				`wrong-${yield* randomUuid}@ryot.test`,
				url.pathname,
			);
			expect(yield* page(wrong)).toContain("No matching Cloud account");
			const fresh = yield* signInThroughWebsite(site, email, url.pathname);
			const html = yield* page(fresh);
			const proof = html.match(/name="proof"[^>]+value="([a-f0-9]+)"/)?.[1];
			assert(proof, "Expected a confirmation for the linked account");
			const submit = (session: string) =>
				webRequest(url, {
					method: "POST",
					headers: { Cookie: session },
					body: new URLSearchParams({ proof, confirm: "delete" }),
				});
			yield* submit(wrong);
			expect(yield* page(fresh)).toContain("Permanently delete my Cloud account");
			const updated = "2026-12-17T10:00:00Z";
			recordSubscription(site.origin, "paddle", { ...cloud, unavailable: true }, updated);
			const result = yield* submit(fresh);
			expect(yield* Effect.promise(() => result.text())).toContain("We received your request");
			const pending = yield* site.customerFor(customerId);
			expect(pending.deletionOperation).not.toBeNull();
			expect(pending.deletionCancelled).toBe(false);
			expect(pending.ryotUserId).not.toBeNull();
			recordSubscription(site.origin, "paddle", cloud, updated);
			yield* site.replaceDeletionOperation(customerId, yield* randomUuid);
			site.inbox.rejectNextDelivery();
			yield* site.restart;
			yield* Effect.sync(() =>
				site.inbox.rejected.some(
					(mail) => mail.subject === "Your Ryot Cloud account has been deleted",
				),
			).pipe(
				Effect.filterOrFail(Boolean, () => "Expected rejected deletion email"),
				Effect.retry({ times: 400, schedule: Schedule.spaced("100 millis") }),
			);
			expect((yield* site.customerFor(customerId)).ryotUserId).toBeNull();
			const support = yield* webRequest(new URL("/support", site.origin), {
				headers: { Cookie: cookie },
			});
			const tickets = yield* Effect.promise(() => support.text());
			expect(tickets).not.toContain("Issue for cloud");
			expect(tickets).toContain("Issue for self_hosted");
			expect(tickets).toContain("Issue for general");
			yield* site.restart;
			yield* site.inbox
				.findMessage(email, "Your Ryot Cloud account has been deleted")
				.pipe(Effect.retry({ times: 9 }));
			expect(
				(yield* deliverPaddleEvent(site.origin, {
					...cloud,
					kind: "resumed",
					eventId: yield* randomUuid,
				})).status,
			).toBe(200);
			expect((yield* site.customerFor(customerId)).ryotUserId).toBeNull();
			const purchases = yield* site.purchasesFor(customerId);
			expect(
				purchases.find((p) => p.providerSubscriptionId === cloud.subscriptionId)?.retired,
			).toBe(true);
			const verification = yield* webRequest(new URL("/api/pro-key/verify", site.origin), {
				method: "POST",
				headers: { Authorization: `Bearer ${key}` },
			});
			expect(yield* Effect.promise((): Promise<unknown> => verification.json())).toEqual({
				valid: true,
			});
			expect(
				(yield* deliverPaddleEvent(site.origin, {
					...cloud,
					eventId: yield* randomUuid,
					subscriptionId: yield* randomUuid,
				})).status,
			).toBe(200);
			const replacement = yield* site.customerFor(customerId);
			expect(replacement.ryotUserId).not.toBeNull();
			expect(replacement.ryotUserId).not.toBe(pending.ryotUserId);
		}),
	60000,
);

it.live(
	"binds an app handoff to its Cloud account and allows web deletion after a Polar plan lapses",
	() =>
		Effect.gen(function* () {
			const { target } = yield* startIsolatedApiServer({
				label: "Cloud deletion",
				extraEnv: { SERVER_DEPLOYMENT: "cloud" },
			});
			const site = yield* startWebsite({
				polar: true,
				instance: { origin: target.frontendUrl, adminToken: target.adminAccessToken },
			});
			const owner = yield* createAuthenticatedClient(target);
			const handoff = yield* owner.client.call((c) =>
				c.account.selfDeletion({ payload: { confirm: false } }),
			);
			assert(handoff.state === "cloud", "Expected a Cloud handoff");
			expect(
				yield* owner.client.call((c) => c.account.selfDeletion({ payload: { confirm: true } })),
			).toEqual({ state: "denied" });
			const path = "/delete-account?ticket=" + handoff.ticket;
			const ownerCookie = yield* signInThroughWebsite(site, owner.email, path);
			yield* site.giveCloudGrant(yield* site.customerIdFor(owner.email), owner.userId);
			const otherEmail = `lapsed-${yield* randomUuid}@ryot.test`;
			const wrongCookie = yield* signInThroughWebsite(site, otherEmail, path);
			const customerId = yield* site.customerIdFor(otherEmail);
			const purchase = {
				customerId,
				product: "cloud" as const,
				subscriptionId: yield* randomUuid,
				providerCustomerId: yield* randomUuid,
			};
			expect((yield* deliverPolarEvent(site.origin, purchase)).status).toBe(200);
			const read = (cookie: string, route: string) =>
				webRequest(new URL(route, site.origin), { headers: { Cookie: cookie } }).pipe(
					Effect.flatMap((response) => Effect.promise(() => response.text())),
				);
			expect(yield* read(wrongCookie, path)).toContain("No matching Cloud account");
			expect(yield* read(ownerCookie, path)).toContain("Permanently delete my Cloud account");
			expect(
				(yield* deliverPolarEvent(site.origin, { ...purchase, kind: "cancelled" })).status,
			).toBe(200);
			const cookie = yield* signInThroughWebsite(site, otherEmail, "/delete-account");
			const html = yield* read(cookie, "/delete-account");
			const proof = html.match(/name="proof"[^>]+value="([a-f0-9]+)"/)?.[1];
			assert(proof, "An expired subscription must still allow deletion");
			const result = yield* webRequest(new URL("/delete-account", site.origin), {
				method: "POST",
				headers: { Cookie: cookie },
				body: new URLSearchParams({ proof, confirm: "delete" }),
			});
			expect(yield* Effect.promise(() => result.text())).toContain("We received your request");
			yield* site.restart;
			yield* site.inbox
				.findMessage(otherEmail, "Your Ryot Cloud account has been deleted")
				.pipe(Effect.retry({ times: 9 }));
			const erased = yield* site.customerFor(customerId);
			expect(erased.ryotUserId).toBeNull();
			expect(erased.email).not.toBe(otherEmail);
			expect(yield* read(ownerCookie, path)).toContain("Permanently delete my Cloud account");
		}),
	90000,
);
