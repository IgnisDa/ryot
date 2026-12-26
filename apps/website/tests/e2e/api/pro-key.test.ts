import { expect } from "bun:test";

import ProKeyRegeneratedEmail from "@ryot-io/email-templates/emails/pro-key-regenerated";
import PurchaseCompleteEmail from "@ryot-io/email-templates/emails/purchase-complete";
import { assert } from "@ryot-io/testing/assert";
import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { webRequest } from "@ryot-io/testing/web-request";
import { DateTime, Deferred, Effect, Fiber } from "effect";

import { gracePeriodDays } from "../../../app/features/billing/renewal";
import { readProKey, signInThroughWebsite, startWebsite } from "../support/harness";
import { deliverPaddleEvent } from "../support/payments";
import { websiteTest } from "../support/test";

const verifyProKey = Effect.fn(function* (origin: string, key: string) {
	const response = yield* webRequest(new URL("/api/pro-key/verify", origin), {
		method: "POST",
		headers: { Authorization: `Bearer ${key}` },
	});
	expect(response.status).toBe(200);
	return yield* Effect.promise((): Promise<unknown> => response.json());
});

const purchaseSelfHosted = Effect.fn(function* (
	website: Effect.Success<ReturnType<typeof startWebsite>>,
	plan: "monthly" | "lifetime",
) {
	const email = `${yield* randomUuid}@ryot.test`;
	const cookie = yield* signInThroughWebsite(website, email);
	const customerId = yield* website.customerIdFor(email);
	const delivery = { plan, customerId, providerCustomerId: yield* randomUuid };
	expect((yield* deliverPaddleEvent(website.origin, delivery)).status).toBe(200);
	const key = yield* readProKey(website.inbox, email, PurchaseCompleteEmail.subject("self_hosted"));
	return { key, email, cookie, delivery, customerId };
});

websiteTest((test) => {
	test.effect(
		"revocation during legacy key rotation also disables the replacement",
		() =>
			Effect.gen(function* () {
				const entered = yield* Deferred.make<void>();
				const release = yield* Deferred.make<void>();
				const site = yield* startWebsite({
					keyUpdate: () =>
						Effect.gen(function* () {
							yield* Deferred.succeed(entered, undefined);
							yield* Deferred.await(release);
							return Response.json({ data: {}, meta: { requestId: "rotation" } });
						}),
				});
				const { email, cookie, delivery, customerId } = yield* purchaseSelfHosted(site, "monthly");
				yield* site.giveLegacyProKey(customerId, "key_rotating");
				const rotate = yield* webRequest(new URL("/me?intent=regenerateProKey", site.origin), {
					method: "POST",
					headers: { Cookie: cookie },
				}).pipe(Effect.forkChild);
				yield* Deferred.await(entered);
				const cancel = yield* deliverPaddleEvent(site.origin, {
					...delivery,
					kind: "cancelled",
				}).pipe(Effect.forkChild({ startImmediately: true }));
				yield* Deferred.succeed(release, undefined);
				expect((yield* Fiber.join(rotate)).status).toBe(200);
				expect((yield* Fiber.join(cancel)).status).toBe(200);
				const key = yield* readProKey(site.inbox, email, ProKeyRegeneratedEmail.subject);
				expect(yield* verifyProKey(site.origin, key)).toEqual({ valid: false });
				expect(site.unkey.requests.map((r) => r.body)).toMatchObject([
					{ enabled: false, keyId: "key_rotating" },
				]);
			}),
		testTimeout,
	);

	test.effect(
		"a suspended subscription keeps its slot and restores the same key after recovery",
		() =>
			Effect.gen(function* () {
				const site = yield* startWebsite();
				const { key, delivery, customerId } = yield* purchaseSelfHosted(site, "monthly");
				expect(
					(yield* deliverPaddleEvent(site.origin, {
						...delivery,
						status: "past_due",
						updatedOn: "2030-01-01T00:00:00Z",
					})).status,
				).toBe(200);
				expect(yield* verifyProKey(site.origin, key)).toMatchObject({ valid: false });
				expect(yield* site.purchasesFor(customerId)).toMatchObject([
					{ isSuspended: true, cancelledOn: null },
				]);
				expect(
					(yield* deliverPaddleEvent(site.origin, {
						...delivery,
						kind: "resumed",
						updatedOn: "2030-01-02T00:00:00Z",
					})).status,
				).toBe(200);
				expect(yield* verifyProKey(site.origin, key)).toMatchObject({ valid: true });
			}),
		testTimeout,
	);

	test.effect(
		"keeps a lifetime Cloud grant when self-hosted Pro is renewed, cancelled and resumed",
		() =>
			Effect.gen(function* () {
				const website = yield* startWebsite();
				const email = `${yield* randomUuid}@ryot.test`;
				const cookie = yield* signInThroughWebsite(website, email);
				const customerId = yield* website.customerIdFor(email);
				const userId = yield* randomUuid;
				yield* website.giveCloudGrant(customerId, userId);
				const [grant] = yield* website.purchasesFor(customerId);
				const delivery = { customerId, providerCustomerId: yield* randomUuid };
				const page = yield* webRequest(new URL("/me", website.origin), {
					headers: { Cookie: cookie },
				});
				const html = yield* Effect.promise(() => page.text());
				expect(html).toContain("Lifetime");
				expect(html).not.toContain("Cancel subscription");

				expect(
					(yield* deliverPaddleEvent(website.origin, { ...delivery, product: "cloud" })).status,
				).toBe(503);
				expect((yield* deliverPaddleEvent(website.origin, delivery)).status).toBe(200);
				const key = yield* readProKey(
					website.inbox,
					email,
					PurchaseCompleteEmail.subject("self_hosted"),
				);
				for (const kind of ["paid", "cancelled", "resumed"] as const) {
					expect((yield* deliverPaddleEvent(website.origin, { ...delivery, kind })).status).toBe(
						200,
					);
					expect(yield* verifyProKey(website.origin, key)).toMatchObject({
						valid: kind !== "cancelled",
					});
					expect((yield* website.customerFor(customerId)).ryotUserId).toBe(userId);
					expect(yield* website.purchasesFor(customerId)).toContainEqual(grant);
				}
			}),
		testTimeout,
	);

	test.effect(
		"reports key status and separates invalid keys from verifier downtime",
		() =>
			Effect.gen(function* () {
				const { unkey, origin } = yield* startWebsite();
				const verify = (authorization: string) =>
					webRequest(new URL("/api/pro-key/verify", origin), {
						method: "POST",
						headers: { Authorization: authorization },
					});
				const malformed = yield* verify("Basic not-a-key");
				expect(malformed.status).toBe(400);
				expect(unkey.requests).toHaveLength(0);

				const valid = yield* verify("Bearer valid-key");
				expect(valid.status).toBe(200);
				expect(yield* Effect.promise(() => valid.json())).toEqual({
					valid: true,
					expiry: "2031-01-01T00:00:00.000Z",
				});

				const invalid = yield* verify("Bearer invalid-key");
				expect(invalid.status).toBe(200);
				expect(yield* Effect.promise(() => invalid.json())).toEqual({ valid: false });

				const unavailable = yield* verify("Bearer upstream-failure");
				expect(unavailable.status).toBe(503);

				const impossibleExpiry = yield* verify("Bearer impossible-expiry-key");
				expect(impossibleExpiry.status).toBe(503);

				const wrongMethod = yield* webRequest(new URL("/api/pro-key/verify", origin));
				expect(wrongMethod.status).toBe(405);
				expect(wrongMethod.headers.get("Allow")).toBe("POST");
				for (const response of [
					valid,
					invalid,
					malformed,
					wrongMethod,
					unavailable,
					impossibleExpiry,
				]) {
					expect(response.headers.get("Cache-Control")).toBe("no-store");
				}
			}),
		testTimeout,
	);

	test.effect(
		"verifies website-issued keys against the customer's current purchase",
		() =>
			Effect.gen(function* () {
				const website = yield* startWebsite();
				const monthly = yield* purchaseSelfHosted(website, "monthly");
				const [purchase] = yield* website.purchasesFor(monthly.customerId);
				assert(purchase.renewOn, "Monthly purchase has no renewal date");
				const expiry = DateTime.add(DateTime.fromDateUnsafe(purchase.renewOn), {
					days: gracePeriodDays,
				});
				expect(yield* verifyProKey(website.origin, monthly.key)).toEqual({
					valid: true,
					expiry: DateTime.formatIso(expiry),
				});
				expect((yield* website.customerFor(monthly.customerId)).proKeyVerifiedOn).not.toBeNull();

				const lifetime = yield* purchaseSelfHosted(website, "lifetime");
				expect(yield* verifyProKey(website.origin, lifetime.key)).toEqual({ valid: true });
				const [perpetual] = yield* website.purchasesFor(lifetime.customerId);
				assert(perpetual.providerOrderId, "Lifetime purchase is missing its order");
				expect(perpetual.providerSubscriptionId).toBeNull();
				expect(
					(yield* deliverPaddleEvent(website.origin, {
						...lifetime.delivery,
						orderId: perpetual.providerOrderId,
					})).status,
				).toBe(200);
				expect(
					(yield* deliverPaddleEvent(website.origin, {
						...lifetime.delivery,
						plan: "monthly",
						kind: "cancelled",
					})).status,
				).toBe(503);
				expect(yield* website.purchasesFor(lifetime.customerId)).toEqual([perpetual]);
				expect(yield* verifyProKey(website.origin, lifetime.key)).toEqual({ valid: true });

				expect(
					(yield* deliverPaddleEvent(website.origin, { ...monthly.delivery, kind: "cancelled" }))
						.status,
				).toBe(200);
				expect(yield* verifyProKey(website.origin, monthly.key)).toEqual({ valid: false });

				expect(
					(yield* deliverPaddleEvent(website.origin, { ...monthly.delivery, kind: "resumed" }))
						.status,
				).toBe(200);
				expect(yield* verifyProKey(website.origin, monthly.key)).toMatchObject({ valid: true });
				expect(website.unkey.requests).toHaveLength(0);
			}),
		testTimeout,
	);

	test.effect(
		"keeps keys from before the move in sync until they are regenerated",
		() =>
			Effect.gen(function* () {
				const website = yield* startWebsite();
				const { key, email, cookie, delivery, customerId } = yield* purchaseSelfHosted(
					website,
					"monthly",
				);
				const accountPage = Effect.fn(function* () {
					const page = yield* webRequest(new URL("/me", website.origin), {
						headers: { Cookie: cookie },
					});
					return yield* Effect.promise(() => page.text());
				});
				const regenerate = Effect.fn(function* () {
					const response = yield* webRequest(
						new URL("/me?intent=regenerateProKey", website.origin),
						{ method: "POST", headers: { Cookie: cookie } },
					);
					expect(response.status).toBe(200);
					return yield* readProKey(website.inbox, email, ProKeyRegeneratedEmail.subject);
				});
				const legacyPrompt = "Make a new key after you update your server to Ryot v11.";
				expect(yield* accountPage()).not.toContain(legacyPrompt);

				const replacement = yield* regenerate();
				expect(replacement).not.toBe(key);
				expect(yield* verifyProKey(website.origin, key)).toEqual({ valid: false });
				expect(yield* verifyProKey(website.origin, replacement)).toMatchObject({ valid: true });

				yield* website.giveLegacyProKey(customerId, "key_legacy");
				expect(yield* accountPage()).toContain(legacyPrompt);
				expect(yield* verifyProKey(website.origin, replacement)).toEqual({ valid: false });

				expect(
					(yield* deliverPaddleEvent(website.origin, { ...delivery, kind: "cancelled" })).status,
				).toBe(200);
				expect(website.unkey.requests.at(-1)).toMatchObject({
					path: "/v2/keys.updateKey",
					body: { enabled: false, keyId: "key_legacy" },
				});
				expect(
					(yield* deliverPaddleEvent(website.origin, { ...delivery, kind: "resumed" })).status,
				).toBe(200);
				expect(website.unkey.requests.at(-1)).toMatchObject({
					path: "/v2/keys.updateKey",
					body: { enabled: true, keyId: "key_legacy" },
				});

				const migrated = yield* regenerate();
				expect(website.unkey.requests.at(-1)).toMatchObject({
					path: "/v2/keys.updateKey",
					body: { enabled: false, keyId: "key_legacy" },
				});
				expect((yield* website.customerFor(customerId)).unkeyKeyId).toBeNull();
				expect(yield* accountPage()).not.toContain(legacyPrompt);
				expect(yield* verifyProKey(website.origin, migrated)).toMatchObject({ valid: true });
			}),
		testTimeout,
	);
});
