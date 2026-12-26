import { expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { Effect, Schema } from "effect";

import { fromPromise } from "../../../app/server/effect.server";
import { openWebsiteBrowser } from "../support/browser";
import { readLoginCode, signInThroughWebsite, startWebsite } from "../support/harness";
import { deliverPaddleEvent } from "../support/payments";
import { websiteTest } from "../support/test";

websiteTest((test) => {
	test.effect(
		"opens the privacy policy and deletion instructions without signing in",
		() =>
			Effect.gen(function* () {
				const website = yield* startWebsite();
				const page = yield* openWebsiteBrowser();
				yield* fromPromise(() => page.goto(website.origin));
				yield* fromPromise(() => page.getByRole("link", { name: "Privacy policy" }).click());
				yield* fromPromise(() =>
					page.getByRole("link", { name: "Optional app statistics" }).click(),
				);
				yield* fromPromise(() => page.waitForURL("**#statistics"));
				yield* fromPromise(() =>
					page.getByRole("heading", { name: "Optional app statistics" }).waitFor(),
				);
				yield* fromPromise(() =>
					page.getByRole("link", { name: "request Cloud deletion online" }).click(),
				);
				yield* fromPromise(() => page.waitForURL("**/delete-account"));
				expect(yield* fromPromise(() => page.locator('script[src*="umami"]').count())).toBe(0);
			}),
		testTimeout,
	);

	test.effect(
		"signs in with an emailed code and protects the account after sign-out",
		() =>
			Effect.gen(function* () {
				const website = yield* startWebsite();
				const page = yield* openWebsiteBrowser();
				const email = "login@ryot.test";

				yield* fromPromise(() => page.goto(`${website.origin}/me`));
				yield* fromPromise(() => page.waitForURL("**/#start-here"));
				const registration = page.locator("#start-here");
				yield* fromPromise(() => registration.getByLabel("Email", { exact: true }).fill(email));
				yield* fromPromise(() =>
					registration.getByRole("button", { name: "Email me a sign-in code" }).click(),
				);
				const code = yield* readLoginCode(website.inbox, email);
				const codeInput = registration.locator("input[name=otpCode]");
				const verify = registration.getByRole("button", { name: "Verify code" });
				yield* fromPromise(() => codeInput.fill(code === "000000" ? "111111" : "000000"));
				yield* fromPromise(() => verify.click());
				yield* fromPromise(() =>
					registration
						.getByRole("alert")
						.getByText("Couldn't sign you in with that code.")
						.waitFor(),
				);
				yield* fromPromise(() => codeInput.press("ControlOrMeta+a"));
				yield* fromPromise(() => codeInput.pressSequentially(code));
				yield* fromPromise(() => verify.click());
				yield* fromPromise(() => page.waitForURL("**/me"));
				yield* fromPromise(() => page.getByRole("button", { name: "Sign out" }).click());
				yield* fromPromise(() => page.waitForURL("**/#start-here"));
				yield* fromPromise(() => page.goto(`${website.origin}/me`));
				yield* fromPromise(() => page.waitForURL("**/#start-here"));
			}),
		testTimeout,
	);

	test.effect(
		"hands the selected self-hosted plan to checkout and shows the paid plan",
		() =>
			Effect.gen(function* () {
				const website = yield* startWebsite();
				const email = "purchase@ryot.test";
				const cookie = yield* signInThroughWebsite(website, email);
				const page = yield* openWebsiteBrowser();
				yield* fromPromise(() =>
					page
						.context()
						.addCookies([
							{
								name: "WebsiteAuth",
								url: website.origin,
								value: cookie.slice("WebsiteAuth=".length),
							},
						]),
				);
				yield* fromPromise(() => page.goto(`${website.origin}/me`));
				yield* fromPromise(() =>
					page.getByRole("button", { exact: true, name: "Self-hosted" }).click(),
				);
				yield* fromPromise(() => page.getByRole("button", { name: "Choose lifetime" }).click());
				const checkoutData = yield* fromPromise(() =>
					page.locator("body[data-paddle-checkout]").getAttribute("data-paddle-checkout"),
				);
				const checkout = yield* Schema.decodeUnknownEffect(
					Schema.fromJsonString(
						Schema.Struct({
							transactionId: Schema.String,
							customer: Schema.Struct({ email: Schema.String }),
						}),
					),
				)(checkoutData);
				expect(checkout.customer.email).toBe(email);
				const customerId = yield* website.customerIdFor(email);
				expect(website.subscriptions.requests.at(-1)).toMatchObject({
					path: "/transactions",
					body: {
						custom_data: { customerId },
						items: [{ quantity: 1, price_id: "pri_01kzgt9sztgq4jrd6sc408mbse" }],
					},
				});
				const paid = yield* deliverPaddleEvent(website.origin, {
					customerId,
					plan: "lifetime",
					orderId: checkout.transactionId,
					providerCustomerId: "purchase-paddle-customer",
				});
				expect(paid.status).toBe(200);
				yield* fromPromise(() => page.reload());
				yield* fromPromise(() => page.getByRole("heading", { name: "Self-hosted" }).waitFor());
				yield* fromPromise(() => page.getByText("Lifetime", { exact: true }).waitFor());
				yield* fromPromise(() => page.getByRole("heading", { name: "Pro key" }).waitFor());
				yield* fromPromise(() =>
					page.getByRole("button", { exact: true, name: "Ryot Cloud" }).waitFor(),
				);
				expect(
					yield* fromPromise(() => page.getByRole("button", { name: "Choose lifetime" }).count()),
				).toBe(0);
				return undefined;
			}),
		testTimeout,
	);
});
