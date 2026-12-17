import ProKeyRegeneratedEmail from "@ryot-io/email-templates/emails/pro-key-regenerated";
import { UserId } from "@ryot-io/instance-contract/user";
import { eq } from "drizzle-orm";
import { Effect, Struct } from "effect";
import { data, redirect } from "react-router";
import { match } from "ts-pattern";

import * as schema from "~/drizzle/schema.server";
import {
	getPurchaseInProgress,
	setPurchaseInProgress,
} from "~/features/billing/checkout-status.server";
import {
	cancelSubscription,
	pendingPayment,
	startCheckout,
} from "~/features/billing/checkout.server";
import { withCustomerLock } from "~/features/billing/customer-lock.server";
import { issueProKey } from "~/features/billing/pro-key.server";
import { updateKeyAccess } from "~/features/billing/provisioning.server";
import { startUrl } from "~/lib/general";
import { getDb, getPrices, getServerVariables } from "~/server/config.server";
import { fromPromise } from "~/server/effect.server";
import { getActionIntent } from "~/server/forms.server";
import { resetUserPassword } from "~/server/instance-admin.server";
import { sendEmail } from "~/server/mail.server";

import {
	getCustomerFromCookie,
	getCustomerWithActivePurchases,
	signOutCustomer,
} from "./session.server";

export const loadAccount = (request: Request) =>
	Effect.gen(function* () {
		const customer = yield* getCustomerWithActivePurchases(request);
		if (!customer) {
			return redirect(startUrl);
		}
		const customerDetails = {
			...Struct.pick(customer, [
				"id",
				"email",
				"paddleCustomerId",
				"paymentProvider",
				"ryotUserId",
				"oidcIssuerId",
				"proKey",
			]),
			purchases: customer.purchases.map((p) =>
				Struct.omit(p, ["paymentProvider", "providerSubscriptionId"]),
			),
		};

		const serverVariables = getServerVariables();
		const isCancelling = customerDetails.purchases.some((purchase) => purchase.isCancelling);
		const available = getPrices(customerDetails.paymentProvider).filter(
			(product) => !customer.purchases.some((p) => p.productType === product.type),
		);
		const pending = (product: (typeof available)[number]) =>
			getPurchaseInProgress(customerDetails.id, product.type);
		const isPurchaseInProgress = available.some(pending);
		return {
			isCancelling,
			customerDetails,
			isPurchaseInProgress,
			isSandbox: !!serverVariables.PADDLE_SANDBOX,
			clientToken: serverVariables.PADDLE_CLIENT_TOKEN,
			paymentProvider: customerDetails.paymentProvider,
			prices: customer.purchases.some((p) => !p.linked)
				? []
				: available.filter((product) => !pending(product)),
		};
	});

const performAction = (request: Request) =>
	Effect.gen(function* () {
		const intent = getActionIntent(request);
		const customer = yield* getCustomerWithActivePurchases(request);
		const blocked = customer?.purchases.some((p) => !p.linked);
		return yield* match(intent)
			.with("regenerateProKey", () =>
				Effect.gen(function* () {
					if (!customer?.proKey || (yield* pendingPayment(customer.id, "self_hosted"))) {
						return data(
							{ error: "Your Pro key cannot be replaced right now. Try again later." },
							{ status: 409 },
						);
					}
					if (customer.unkeyKeyId) {
						yield* updateKeyAccess(customer.unkeyKeyId, false);
					}
					const issued = yield* issueProKey;
					yield* fromPromise(() =>
						getDb()
							.update(schema.customer)
							.set({ unkeyKeyId: null, proKeyHash: issued.hash })
							.where(eq(schema.customer.id, customer.id)),
					);
					yield* sendEmail({
						recipient: customer.email,
						subject: ProKeyRegeneratedEmail.subject,
						element: ProKeyRegeneratedEmail({ proKey: issued.key }),
					});
					return data({ success: true });
				}),
			)
			.with("cancelSubscription", () => {
				if (!customer) {
					return Effect.succeed(new Response(null, { status: 401 }));
				}
				const purchaseId = new URL(request.url).searchParams.get("purchase");
				const purchase = customer.purchases.find(({ id }) => id === purchaseId);
				if (!purchase || (purchase.planType !== "monthly" && purchase.planType !== "yearly")) {
					return Effect.succeed(new Response(null, { status: 400 }));
				}
				if (!purchase.providerSubscriptionId || purchase.endsOn || purchase.isCancelling) {
					return Effect.succeed(new Response(null, { status: 409 }));
				}
				return cancelSubscription(customer, purchase).pipe(Effect.as(data({ success: true })));
			})
			.with("checkoutPolar", "checkoutPaddle", "checkoutCompleted", () =>
				Effect.gen(function* () {
					if (
						!customer ||
						blocked ||
						customer.paymentProvider !== (intent === "checkoutPolar" ? "polar" : "paddle")
					) {
						return new Response(null, { status: 401 });
					}
					const form = yield* fromPromise(() => request.formData());
					const priceId = form.get("priceId");
					if (typeof priceId !== "string") {
						return new Response(null, { status: 400 });
					}
					if (intent === "checkoutCompleted") {
						const product = getPrices("paddle").find((p) =>
							p.prices.some((price) => price.priceId === priceId),
						);
						if (product && !customer.purchases.some((p) => p.productType === product.type)) {
							setPurchaseInProgress(customer.id, product.type);
						}
						return data({ success: true });
					}
					const result = yield* startCheckout(customer, priceId);
					if (!result) {
						return data(
							{ error: "This checkout is no longer available. Refresh your account." },
							{ status: 409 },
						);
					}
					return result.url ? redirect(result.url) : data({ transactionId: result.id });
				}),
			)
			.with("generateResetLink", () =>
				Effect.gen(function* () {
					if (!customer?.ryotUserId) {
						return data({
							error:
								"We couldn't find a Ryot Cloud sign-in for this account. Open a support ticket and we'll fix it.",
						});
					}
					if (customer.oidcIssuerId) {
						return data({ error: "You sign in with Google, so there's no password to reset." });
					}

					return yield* resetUserPassword(UserId.make(customer.ryotUserId)).pipe(
						Effect.map((reset) => data({ email: reset.email, resetUrl: reset.resetUrl })),
						Effect.catchCause(() =>
							Effect.succeed(
								data({ error: "We couldn't create a reset link. Try again in a few minutes." }),
							),
						),
					);
				}),
			)
			.with("logout", signOutCustomer)
			.otherwise(() => Effect.succeed(new Response(null, { status: 400 })));
	});

export const updateAccount = Effect.fn(function* (request: Request) {
	const customer = yield* getCustomerFromCookie(request);
	const work = performAction(request);
	return customer ? yield* withCustomerLock(customer.id, work) : yield* work;
});
