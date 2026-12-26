import { expect } from "bun:test";

import { startFakeHttpServerScoped } from "@ryot-io/testing/fake-http-server";
import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { webRequest } from "@ryot-io/testing/web-request";
import { DateTime, Effect } from "effect";

import { signInThroughWebsite, startWebsite } from "../support/harness";
import { deliverPaddleEvent, deliverPolarEvent, recordSubscription } from "../support/payments";
import { websiteTest } from "../support/test";

const subscription = Effect.fn(function* (site: Effect.Success<ReturnType<typeof startWebsite>>) {
	const email = `${yield* randomUuid}@ryot.test`;
	const cookie = yield* signInThroughWebsite(site, email);
	const customerId = yield* site.customerIdFor(email);
	const sale = {
		customerId,
		subscriptionId: yield* randomUuid,
		updatedOn: "2027-01-01T00:00:00Z",
		providerCustomerId: yield* randomUuid,
	};
	return { sale, cookie, customerId };
});

const failFirstUpdate = () => {
	let first = true;
	return () =>
		Effect.sync(() => {
			if (first) {
				first = false;
				return new Response(null, { status: 400 });
			}
			return Response.json({ data: {}, meta: { requestId: "retry" } });
		});
};

websiteTest((test) => {
	test.effect(
		"a signed cancellation settles an interrupted Cloud order during a provider outage once the instance confirms it",
		() =>
			Effect.gen(function* () {
				const revokePath = "/api/instance-admin/users/provision/revoke";
				let instanceAvailable = false;
				const instance = yield* startFakeHttpServerScoped((url) =>
					instanceAvailable && url.pathname === revokePath
						? Response.json({ userId: null })
						: new Response(null, { status: 503 }),
				);
				const site = yield* startWebsite({
					instance: { origin: instance.url, adminToken: "test-website-admin-key" },
				});
				const { sale, customerId } = yield* subscription(site);
				const eventId = yield* randomUuid;
				const cloud = { ...sale, product: "cloud" as const };
				expect((yield* deliverPaddleEvent(site.origin, { ...cloud, eventId })).status).toBe(503);
				expect((yield* site.customerFor(customerId)).ryotUserId).toBeNull();
				const cancel = {
					...cloud,
					unavailable: true,
					kind: "cancelled" as const,
					eventId: yield* randomUuid,
					updatedOn: "2027-01-02T00:00:00Z",
				};
				expect((yield* deliverPaddleEvent(site.origin, cancel)).status).toBe(503);
				expect(instance.requests.at(-1)).toMatchObject({
					path: revokePath,
					body: { ownerId: customerId, disposition: "cancel" },
				});
				instanceAvailable = true;
				expect((yield* deliverPaddleEvent(site.origin, cancel)).status).toBe(200);
				expect(yield* site.completedEvent(eventId)).toMatchObject({ notice: null, pending: null });
				expect(yield* site.purchasesFor(customerId)).toHaveLength(0);
			}),
		testTimeout,
	);

	test.effect(
		"a retry reapplies key access even when provider state returns to the saved purchase",
		() =>
			Effect.gen(function* () {
				const site = yield* startWebsite({ keyUpdate: failFirstUpdate() });
				const { sale, customerId } = yield* subscription(site);
				expect((yield* deliverPaddleEvent(site.origin, sale)).status).toBe(200);
				yield* site.giveLegacyProKey(customerId, "key_restore");
				const eventId = yield* randomUuid;
				expect(
					(yield* deliverPaddleEvent(site.origin, {
						...sale,
						eventId,
						status: "past_due",
						updatedOn: "2027-01-02T00:00:00Z",
					})).status,
				).toBe(503);
				expect((yield* deliverPaddleEvent(site.origin, { ...sale, eventId })).status).toBe(200);
				expect(site.unkey.requests.map((r) => r.body)).toMatchObject([
					{ enabled: false, keyId: "key_restore" },
					{ enabled: true, keyId: "key_restore" },
				]);
				expect(yield* site.completedEvent(eventId)).toMatchObject({ pending: null });
			}),
		testTimeout,
	);

	test.effect(
		"startup settles a cancelled first sale after failed email without another webhook",
		() =>
			Effect.gen(function* () {
				const site = yield* startWebsite();
				const { sale, customerId } = yield* subscription(site);
				const eventId = yield* randomUuid;
				site.inbox.rejectNextDelivery();
				expect((yield* deliverPolarEvent(site.origin, { ...sale, eventId })).status).toBe(503);
				expect(yield* site.purchasesFor(customerId)).toHaveLength(0);
				const count = site.inbox.messages.length;
				const updatedOn = "2027-01-02T00:00:00Z";
				recordSubscription(
					site.origin,
					"polar",
					{ ...sale, updatedOn, kind: "cancelled" },
					updatedOn,
				);
				yield* site.restart;
				expect(yield* site.completedEvent(eventId)).toMatchObject({ notice: null, pending: null });
				expect(yield* site.purchasesFor(customerId)).toHaveLength(0);
				expect(site.inbox.messages).toHaveLength(count);
			}),
		testTimeout,
	);

	test.effect(
		"a signed cancellation during an outage suspends only a linked subscription until startup recovers it",
		() =>
			Effect.gen(function* () {
				const site = yield* startWebsite();
				for (const provider of ["paddle", "polar"] as const) {
					const send = provider === "paddle" ? deliverPaddleEvent : deliverPolarEvent;
					const { sale, customerId } = yield* subscription(site);
					yield* site.giveCloudGrant(customerId, yield* randomUuid);
					const [grant] = yield* site.purchasesFor(customerId);
					expect((yield* send(site.origin, sale)).status).toBe(200);
					const cancel = { ...sale, unavailable: true, kind: "cancelled" as const };
					expect((yield* send(site.origin, cancel)).status).toBe(503);
					expect(
						(yield* send(site.origin, {
							...cancel,
							subscriptionId: yield* randomUuid,
							updatedOn: "2027-01-02T00:00:00Z",
						})).status,
					).toBe(503);
					const [purchase] = yield* site.purchasesFor(customerId);
					expect(purchase.isSuspended).toBe(false);
					const revoked = {
						...cancel,
						eventId: yield* randomUuid,
						updatedOn: "2027-01-03T00:00:00Z",
					};
					expect((yield* send(site.origin, revoked)).status).toBe(200);
					expect((yield* send(site.origin, revoked)).status).toBe(200);
					const [suspended] = yield* site.purchasesFor(customerId);
					expect(suspended).toMatchObject({
						id: purchase.id,
						isSuspended: true,
						cancelledOn: null,
					});
					const updatedOn = "2027-01-04T00:00:00Z";
					recordSubscription(site.origin, provider, { ...sale, updatedOn }, updatedOn);
					yield* site.restart;
					yield* site.completedEvent(`sync:${purchase.id}:${suspended.updatedOn.getTime()}`);
					const [active, unchanged] = yield* site.purchasesFor(customerId);
					expect(active).toMatchObject({ id: purchase.id, cancelledOn: null, isSuspended: false });
					expect(unchanged).toEqual(grant);
				}
			}),
		testTimeout,
	);

	test.effect(
		"an older Polar delivery retries the newest failed revocation and blocks key rotation until settled",
		() =>
			Effect.gen(function* () {
				const site = yield* startWebsite({ keyUpdate: failFirstUpdate() });
				const { sale, cookie, customerId } = yield* subscription(site);
				expect((yield* deliverPolarEvent(site.origin, sale)).status).toBe(200);
				yield* site.giveLegacyProKey(customerId, "key_retry");
				const revoke = (updatedOn: string) =>
					deliverPolarEvent(site.origin, {
						...sale,
						updatedOn,
						kind: "cancelled",
						unavailable: true,
					});
				const newest = "2027-01-03T00:00:00Z";
				expect((yield* revoke(newest)).status).toBe(503);
				const rotation = yield* webRequest(new URL("/me?intent=regenerateProKey", site.origin), {
					method: "POST",
					headers: { Cookie: cookie },
				});
				expect(rotation.status).toBe(409);
				expect(yield* Effect.promise(() => rotation.text())).toContain("cannot be replaced");
				expect((yield* revoke("2027-01-02T00:00:00Z")).status).toBe(200);
				expect(yield* site.purchasesFor(customerId)).toMatchObject([
					{ isSuspended: true, providerUpdatedOn: DateTime.toDateUtc(DateTime.makeUnsafe(newest)) },
				]);
				expect(site.unkey.requests.at(-1)?.body).toMatchObject({
					enabled: false,
					keyId: "key_retry",
				});
			}),
		testTimeout,
	);
});
