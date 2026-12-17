import { CheckoutEventNames, type Paddle } from "@paddle/paddle-js";
import PurchaseCompleteEmail from "@ryot/transactional/emails/purchase-complete";
import {
	changeCase,
	formatDateToNaiveDate,
	getActionIntent,
} from "@ryot/ts-utils";
import dayjs from "dayjs";
import { eq } from "drizzle-orm";
import { useEffect, useState } from "react";
import { data, Form, redirect, useFetcher, useLoaderData } from "react-router";
import { match } from "ts-pattern";
import { withQuery } from "ufo";
import { customers, PlanTypes, ProductTypes } from "~/drizzle/schema.server";
import { cancelSubscription } from "~/lib/billing.server";
import {
	getCancellation,
	getPurchaseInProgress,
	setCancellation,
	setPurchaseInProgress,
} from "~/lib/caches.server";
import Pricing from "~/lib/components/Pricing";
import { Button } from "~/lib/components/ui/button";
import { Card } from "~/lib/components/ui/card";
import { Label } from "~/lib/components/ui/label";
import {
	findPolarProductId,
	GRACE_PERIOD,
	getDb,
	getPolarClient,
	getPolarProducts,
	getPrices,
	getServerVariables,
	getUnkeyClient,
	getWebsiteAuthCookie,
	type PaddleCustomData,
} from "~/lib/config.server";
import { initializePaddleForApplication, startUrl } from "~/lib/general";
import {
	createUnkeyKey,
	getCustomerWithActivePurchases,
	sendEmail,
} from "~/lib/utilities.server";
import type { Route } from "./+types/me";

export const loader = async ({ request }: Route.LoaderArgs) => {
	const customerDetails = await getCustomerWithActivePurchases(request);
	if (!customerDetails) return redirect(startUrl);

	const serverVariables = getServerVariables();
	const purchases = customerDetails.purchases.map((p) => ({
		id: p.id,
		planType: p.planType,
		productType: p.productType,
		isTrial: p.isTrial,
		needsSupport: unlinked(p),
		cancellationPending: getCancellation(p.id),
		canCancel: !!p.providerSubscriptionId && !p.endsOn,
		endsOn: p.endsOn ? formatDateToNaiveDate(dayjs(p.endsOn)) : null,
		renewOn: p.renewOn ? formatDateToNaiveDate(dayjs(p.renewOn)) : null,
	}));
	const prices =
		customerDetails.paymentProvider === "polar"
			? getPolarProducts()
			: getPrices();
	const available = prices.filter(
		(product) => !purchases.some((p) => p.productType === product.type),
	);
	const pending = (product: (typeof available)[number]) =>
		getPurchaseInProgress(customerDetails.id, product.type);
	return {
		purchases,
		prices: customerDetails.purchases.some(unlinked)
			? []
			: available.filter((product) => !pending(product)),
		customerDetails: {
			id: customerDetails.id,
			email: customerDetails.email,
			paddleCustomerId: customerDetails.paddleCustomerId,
		},
		isCancelling: purchases.some((p) => p.cancellationPending),
		isSandbox: !!serverVariables.PADDLE_SANDBOX,
		clientToken: serverVariables.PADDLE_CLIENT_TOKEN,
		paymentProvider: customerDetails.paymentProvider,
		isPurchaseInProgress: available.some(pending),
	};
};
function unlinked(purchase: {
	isGrant: boolean;
	providerSubscriptionId: string | null;
	providerOrderId: string | null;
}) {
	return (
		!purchase.isGrant &&
		!purchase.providerSubscriptionId &&
		!purchase.providerOrderId
	);
}

export const meta = () => {
	return [{ title: "My account | Ryot" }];
};

export const action = async ({ request }: Route.ActionArgs) => {
	const intent = getActionIntent(request);
	const customer = await getCustomerWithActivePurchases(request);
	const serverVariables = getServerVariables();
	if (
		(intent === "checkoutPolar" || intent === "checkoutPaddle") &&
		customer?.purchases.some(unlinked)
	)
		return data({ error: "Unlinked purchase" }, { status: 409 });
	return await match(intent)
		.with("regenerateUnkeyKey", async () => {
			const pro = customer?.purchases.find(
				(p) => p.productType === "self_hosted",
			);
			if (!customer || !pro)
				return data({ error: "No active Pro subscription" }, { status: 403 });
			if (!customer.unkeyKeyId) throw new Error("No unkey key found");
			const unkey = getUnkeyClient();
			await unkey.keys.updateKey({
				enabled: false,
				keyId: customer.unkeyKeyId,
			});
			const renewOnDayjs = pro.renewOn ? dayjs(pro.renewOn) : undefined;
			const created = await createUnkeyKey(
				customer,
				renewOnDayjs ? renewOnDayjs.add(GRACE_PERIOD, "days") : undefined,
			);
			await getDb()
				.update(customers)
				.set({ unkeyKeyId: created.keyId })
				.where(eq(customers.id, customer.id));
			const emailElement = PurchaseCompleteEmail({
				planType: pro.planType,
				renewOn: pro.renewOn
					? formatDateToNaiveDate(dayjs(pro.renewOn))
					: undefined,
				details: { __typename: "self_hosted", key: created.key },
			});
			if (!emailElement) throw new Error("Failed to create email element");
			await sendEmail({
				element: emailElement,
				recipient: customer.email,
				subject: PurchaseCompleteEmail.subject,
			});
			return data({});
		})
		.with("cancelSubscription", async () => {
			if (!customer) return data({ error: "Sign in first" }, { status: 401 });
			const id = new URL(request.url).searchParams.get("purchase");
			const purchase = customer.purchases.find((p) => p.id === id);
			if (
				!purchase?.providerSubscriptionId ||
				!purchase.paymentProvider ||
				purchase.endsOn ||
				getCancellation(purchase.id)
			)
				return data({ error: "Cannot cancel this plan" }, { status: 400 });
			const owner =
				purchase.paymentProvider === "paddle"
					? customer.paddleCustomerId
					: customer.polarCustomerId;
			if (!owner)
				return data(
					{ error: "Subscription needs reconciliation" },
					{ status: 409 },
				);
			await cancelSubscription(
				purchase.paymentProvider,
				purchase.providerSubscriptionId,
				owner,
			);
			setCancellation(purchase.id);
			return data({ success: true });
		})
		.with("checkoutPolar", async () => {
			if (!customer) throw new Error("No customer found");
			if (customer.paymentProvider !== "polar")
				throw new Error("Customer is not on Polar");

			const formData = await request.formData();
			const productType = ProductTypes.parse(formData.get("productType"));
			const planType = PlanTypes.parse(formData.get("planType"));
			if (customer.purchases.some((p) => p.productType === productType))
				return data({ error: "Already purchased" }, { status: 409 });
			const productId = findPolarProductId(productType, planType);

			if (!productId) throw new Error("Polar product not found");

			const polar = getPolarClient();
			const frontendUrl = serverVariables.FRONTEND_URL;
			const checkout = await polar.checkouts.create({
				products: [productId],
				customer_email: customer.email,
				external_customer_id: customer.id,
				success_url: `${frontendUrl}/me`,
			});

			setPurchaseInProgress(customer.id, productType);
			return redirect(checkout.url);
		})
		.with("checkoutPaddle", "checkoutCompleted", async () => {
			if (!customer || customer.paymentProvider !== "paddle")
				return data({ error: "Invalid checkout" }, { status: 401 });
			const form = await request.formData();
			const priceId = form.get("priceId");
			const product = getPrices().find((p) =>
				p.prices.some((price) => price.priceId && price.priceId === priceId),
			);
			if (
				typeof priceId !== "string" ||
				!product ||
				customer.purchases.some((p) => p.productType === product.type)
			)
				return data({ error: "Unavailable plan" }, { status: 409 });
			if (intent === "checkoutCompleted") {
				setPurchaseInProgress(customer.id, product.type);
				return data({});
			}
			return data({ priceId });
		})
		.with("logout", async () => {
			const cookies = await getWebsiteAuthCookie().serialize("", {
				expires: new Date(0),
			});
			return data({}, { headers: { "set-cookie": cookies } });
		})
		.run();
};

export default function Index() {
	const fetcher = useFetcher<{ priceId?: string }>();
	const [paddle, setPaddle] = useState<Paddle>();
	const loaderData = useLoaderData<typeof loader>();

	const isCancelLoading = fetcher.state !== "idle";
	const { paddleCustomerId, id, email } = loaderData.customerDetails;
	useEffect(() => {
		if (!fetcher.data?.priceId) return;
		paddle?.Checkout.open({
			items: [{ priceId: fetcher.data.priceId, quantity: 1 }],
			settings: paddleCustomerId ? { allowLogout: false } : undefined,
			customData: { customerId: id } satisfies PaddleCustomData,
			customer: paddleCustomerId ? { id: paddleCustomerId } : { email },
		});
	}, [fetcher.data, paddle, paddleCustomerId, id, email]);

	useEffect(() => {
		if (
			!paddle &&
			loaderData.paymentProvider === "paddle" &&
			loaderData.prices.length
		)
			initializePaddleForApplication(
				loaderData.clientToken,
				loaderData.isSandbox,
				loaderData.customerDetails.paddleCustomerId,
			).then((paddleInstance) => {
				if (paddleInstance) {
					paddleInstance.Update({
						eventCallback: (data) => {
							if (data.name === CheckoutEventNames.CHECKOUT_COMPLETED) {
								paddleInstance.Checkout.close();
								const formData = new FormData();
								formData.set("priceId", data.data?.items[0]?.price_id ?? "");
								fetcher.submit(formData, {
									method: "POST",
									action: withQuery(".", { intent: "checkoutCompleted" }),
								});
							}
						},
					});
					setPaddle(paddleInstance);
				}
			});
	}, [
		paddle,
		loaderData.isSandbox,
		loaderData.paymentProvider,
		loaderData.prices.length,
		loaderData.clientToken,
		loaderData.customerDetails.paddleCustomerId,
	]);

	return (
		<>
			{loaderData.isCancelling ? (
				<div
					role="alert"
					className="mx-auto mt-6 w-full max-w-md rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
				>
					Cancellation in progress. This can take a minute to sync. Please
					refresh the page after a minute to see the updated status.
				</div>
			) : null}
			{loaderData.isPurchaseInProgress ? (
				<div
					role="alert"
					className="mx-auto mt-6 w-full max-w-md rounded-md border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900"
				>
					Purchase in progress. This can take a minute to sync. Please refresh
					the page after a minute to see the updated status.
				</div>
			) : null}
			{loaderData.purchases.map((purchase) => (
				<Card
					key={purchase.id}
					className="mx-auto mt-10 grid w-full max-w-md gap-4 p-6"
				>
					<h2 className="text-xl font-semibold">
						{purchase.productType === "cloud"
							? "Ryot Cloud"
							: "Self-hosted Pro"}
					</h2>
					<div>
						<Label>{changeCase(purchase.planType)}</Label>
						<p>{email}</p>
					</div>
					{purchase.endsOn ? (
						<p>Ends on {purchase.endsOn}</p>
					) : purchase.renewOn ? (
						<p>
							{purchase.isTrial ? "Trial ends" : "Renews"} on {purchase.renewOn}
						</p>
					) : null}
					{purchase.productType === "self_hosted" ? (
						<Form
							method="POST"
							action={withQuery(".", { intent: "regenerateUnkeyKey" })}
							onSubmit={(event) => {
								if (
									!confirm(
										"Replace the current Pro key? The old key will stop working immediately.",
									)
								)
									event.preventDefault();
							}}
						>
							<Button type="submit">Regenerate Pro key</Button>
						</Form>
					) : null}
					{purchase.needsSupport ? (
						<p>Contact support to manage this purchase or add another plan.</p>
					) : null}
					{purchase.canCancel && !purchase.cancellationPending ? (
						<fetcher.Form
							method="POST"
							action={withQuery(".", {
								intent: "cancelSubscription",
								purchase: purchase.id,
							})}
							onSubmit={(event) => {
								if (
									!confirm(
										"Cancel this subscription and end access to this plan immediately?",
									)
								)
									event.preventDefault();
							}}
						>
							<Button
								variant="outline"
								disabled={isCancelLoading}
								type="submit"
							>
								Cancel subscription
							</Button>
						</fetcher.Form>
					) : null}
				</Card>
			))}
			{loaderData.prices.length ? (
				<Pricing
					key={loaderData.prices.map((p) => p.type).join("-")}
					isLoggedIn
					prices={loaderData.prices}
					onClick={(priceId, productType, planType) => {
						if (loaderData.paymentProvider === "polar") {
							const formData = new FormData();
							formData.append("planType", planType);
							formData.append("productType", productType);
							fetcher.submit(formData, {
								method: "POST",
								action: withQuery(".", { intent: "checkoutPolar" }),
							});
							return;
						}

						fetcher.submit(
							{ priceId },
							{
								method: "POST",
								action: withQuery(".", { intent: "checkoutPaddle" }),
							},
						);
					}}
				/>
			) : null}
			<div className="mt-4 md:px-10 flex gap-4 justify-end items-center w-full">
				<Form
					method="POST"
					className="pb-6"
					action={withQuery(".", { intent: "logout" })}
				>
					<Button type="submit">Sign out</Button>
				</Form>
			</div>
		</>
	);
}
