import ProKeyRegeneratedEmail from "@ryot-io/email-templates/emails/pro-key-regenerated";
import { UserId } from "@ryot-io/instance-contract/user";
import { eq } from "drizzle-orm";
import { Effect, Struct } from "effect";
import { data, redirect } from "react-router";
import { match } from "ts-pattern";

import * as schema from "~/drizzle/schema.server";
import {
	getCancellation,
	getPurchaseInProgress,
	setPurchaseInProgress,
} from "~/features/billing/checkout-status.server";
import { beginPolarCheckout, cancelSubscription } from "~/features/billing/checkout.server";
import { issueProKey } from "~/features/billing/pro-key.server";
import { updateKeyAccess } from "~/features/billing/provisioning.server";
import { startUrl } from "~/lib/general";
import { getDb, getPrices, getServerVariables } from "~/server/config.server";
import { fromPromise } from "~/server/effect.server";
import { getActionIntent } from "~/server/forms.server";
import { resetUserPassword } from "~/server/instance-admin.server";
import { sendEmail } from "~/server/mail.server";

import { getCustomerWithActivePurchase, signOutCustomer } from "./session.server";

export const loadAccount = (request: Request) =>
	Effect.gen(function* () {
		const customer = yield* getCustomerWithActivePurchase(request);
		if (!customer) {
			return redirect(startUrl);
		}
		const customerDetails = Struct.omit(customer, ["proKeyHash"]);

		const serverVariables = getServerVariables();
		const isCancelling = getCancellation(customerDetails.id);
		const isPurchaseInProgress = getPurchaseInProgress(customerDetails.id);
		return {
			isCancelling,
			customerDetails,
			isPurchaseInProgress,
			renewOn: customerDetails.renewOn,
			isSandbox: !!serverVariables.PADDLE_SANDBOX,
			clientToken: serverVariables.PADDLE_CLIENT_TOKEN,
			paymentProvider: customerDetails.paymentProvider,
			prices: getPrices(customerDetails.paymentProvider),
		};
	});

export const updateAccount = (request: Request) =>
	Effect.gen(function* () {
		const intent = getActionIntent(request);
		const customer = yield* getCustomerWithActivePurchase(request);
		return yield* match(intent)
			.with("regenerateProKey", () =>
				Effect.gen(function* () {
					if (!customer?.proKey) {
						throw new Error("No Pro key found");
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
					return data({});
				}),
			)
			.with("cancelSubscription", () =>
				customer
					? cancelSubscription(customer).pipe(Effect.as(data({ success: true })))
					: Effect.succeed(new Response(null, { status: 401 })),
			)
			.with("checkoutPolar", () =>
				customer
					? beginPolarCheckout(customer, request)
					: Effect.succeed(new Response(null, { status: 401 })),
			)
			.with("checkoutPaddle", () =>
				Effect.sync(() => {
					if (!customer) {
						throw new Error("No customer found");
					}
					setPurchaseInProgress(customer.id);
					return data({});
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
