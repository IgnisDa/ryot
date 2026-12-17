import { CheckoutEventNames, type Paddle } from "@paddle/paddle-js";
import {
	changeCase,
	formatDateToNaiveDate,
	getActionIntent,
} from "@ryot/ts-utils";
import dayjs from "dayjs";
import { eq } from "drizzle-orm";
import { useEffect, useState } from "react";
import { data, Form, redirect, useFetcher } from "react-router";
import { match } from "ts-pattern";
import { withQuery } from "ufo";
import { customers } from "~/drizzle/schema.server";
import {
	getCancellation,
	getPurchaseInProgress,
	setCancellation,
	setPurchaseInProgress,
} from "~/lib/caches.server";
import { pendingPayment, startCheckout, unlinked } from "~/lib/checkout.server";
import Pricing from "~/lib/components/Pricing";
import { Button } from "~/lib/components/ui/button";
import { Card } from "~/lib/components/ui/card";
import { Label } from "~/lib/components/ui/label";
import {
	GRACE_PERIOD,
	getDb,
	getPolarProducts,
	getPrices,
	getServerVariables,
	getUnkeyClient,
	getWebsiteAuthCookie,
} from "~/lib/config.server";
import { withCustomerLock } from "~/lib/customer-lock.server";
import { initializePaddleForApplication, startUrl } from "~/lib/general";
import { cancelSubscription } from "~/lib/provider.server";
import { sendPurchaseNotice } from "~/lib/provisioning.server";
import {
	createUnkeyKey,
	getCustomerFromCookie,
	getOpenPurchases,
} from "~/lib/utilities.server";
import type { Route } from "./+types/me";

export const loader = async ({ request }: Route.LoaderArgs) => {
	const customerDetails = await getCustomerFromCookie(request);
	if (!customerDetails) return redirect(startUrl);

	const serverVariables = getServerVariables();
	const open = await getOpenPurchases(customerDetails.id);
	const purchases = open.map((p) => ({
		id: p.id,
		planType: p.planType,
		productType: p.productType,
		isTrial: p.isTrial,
		isSuspended: p.isSuspended,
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
		prices: open.some(unlinked)
			? []
			: available.filter((product) => !pending(product)),
		customerDetails: {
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
export const meta = () => {
	return [{ title: "My account | Ryot" }];
};

export const action = async ({ request }: Route.ActionArgs) => {
	const intent = getActionIntent(request);
	const customer = await getCustomerFromCookie(request);
	return await match(intent)
		.with("regenerateUnkeyKey", async () => {
			if (!customer) return data({ error: "Sign in first" }, { status: 401 });
			return withCustomerLock(customer.id, async (current) => {
				const purchases = await getOpenPurchases(current.id);
				const pro = purchases.find(
					(p) => p.productType === "self_hosted" && !p.isSuspended,
				);
				if (!pro || !current.unkeyKeyId)
					return data({ error: "No active Pro subscription" }, { status: 403 });
				if (await pendingPayment(current.id, "self_hosted"))
					return data(
						{
							error:
								"Your Pro purchase is being updated. Try regenerating your key in a few minutes.",
						},
						{ status: 403 },
					);
				await getUnkeyClient().keys.updateKey({
					enabled: false,
					keyId: current.unkeyKeyId,
				});
				const created = await createUnkeyKey(
					current,
					pro.renewOn
						? dayjs(pro.renewOn).add(GRACE_PERIOD, "days")
						: undefined,
				);
				await getDb()
					.update(customers)
					.set({ unkeyKeyId: created.keyId })
					.where(eq(customers.id, current.id));
				await sendPurchaseNotice(current, pro, {
					__typename: "self_hosted",
					key: created.key,
				});
				return data({});
			});
		})
		.with("cancelSubscription", async () => {
			if (!customer) return data({ error: "Sign in first" }, { status: 401 });
			const id = new URL(request.url).searchParams.get("purchase");
			const purchases = await getOpenPurchases(customer.id);
			const purchase = purchases.find((p) => p.id === id);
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
		.with("checkoutPolar", "checkoutPaddle", "checkoutCompleted", async () => {
			const provider = intent === "checkoutPolar" ? "polar" : "paddle";
			if (!customer || customer.paymentProvider !== provider)
				return data({ error: "Invalid checkout" }, { status: 401 });
			const form = await request.formData();
			const priceId = form.get("priceId");
			if (typeof priceId !== "string")
				return data({ error: "Invalid price" }, { status: 400 });
			if (intent === "checkoutCompleted") {
				const product = getPrices().find((p) =>
					p.prices.some((price) => price.priceId === priceId),
				);
				if (product) setPurchaseInProgress(customer.id, product.type);
				return data({});
			}
			const checkout = await startCheckout(customer.id, provider, priceId);
			if (!checkout)
				return data(
					{
						error:
							"This purchase is unavailable. Refresh your account to check its status.",
					},
					{ status: 409 },
				);
			if (checkout.url) return redirect(checkout.url);
			return data({ transactionId: checkout.id });
		})
		.with("logout", async () => {
			const cookies = await getWebsiteAuthCookie().serialize("", {
				expires: new Date(0),
			});
			return data({}, { headers: { "set-cookie": cookies } });
		})
		.run();
};

export default function Index(props: Route.ComponentProps) {
	const fetcher = useFetcher<{ transactionId?: string; error?: string }>();
	const [paddle, setPaddle] = useState<Paddle>();
	const { loaderData, actionData } = props;
	const result = fetcher.data ?? actionData;
	const error = result && "error" in result ? result.error : undefined;

	const isSubmitting = fetcher.state !== "idle";
	const { paddleCustomerId, email } = loaderData.customerDetails;
	useEffect(() => {
		if (!fetcher.data?.transactionId) return;
		paddle?.Checkout.open({
			transactionId: fetcher.data.transactionId,
			settings: paddleCustomerId ? { allowLogout: false } : undefined,
			customer: paddleCustomerId ? { id: paddleCustomerId } : { email },
		});
	}, [fetcher.data, paddle, paddleCustomerId, email]);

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
			{typeof error === "string" ? <p role="alert">{error}</p> : null}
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
					{purchase.isSuspended ? (
						<p>Access is suspended. Contact support to resume this plan.</p>
					) : purchase.endsOn ? (
						<p>Ends on {purchase.endsOn}</p>
					) : purchase.renewOn ? (
						<p>
							{purchase.isTrial ? "Trial ends" : "Renews"} on {purchase.renewOn}
						</p>
					) : null}
					{purchase.productType === "self_hosted" && !purchase.isSuspended ? (
						<fetcher.Form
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
							<Button type="submit" disabled={isSubmitting}>
								Regenerate Pro key
							</Button>
						</fetcher.Form>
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
							<Button variant="outline" disabled={isSubmitting} type="submit">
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
					onClick={(priceId) => {
						const intent =
							loaderData.paymentProvider === "polar"
								? "checkoutPolar"
								: "checkoutPaddle";
						fetcher.submit(
							{ priceId },
							{ method: "POST", action: withQuery(".", { intent }) },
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
