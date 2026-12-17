import { CheckoutEventNames, type Paddle } from "@paddle/paddle-js";
import { Effect } from "effect";
import { useEffect, useState } from "react";
import { Form, useFetcher, useLoaderData, useRevalidator } from "react-router";
import { withQuery } from "ufo";

import { loadAccount, updateAccount } from "~/features/account/account.server";
import { planLabels, PriceList, productLabels } from "~/features/billing/Pricing";
import { formatLongDate, initializePaddleForApplication } from "~/lib/general";
import { runPromise } from "~/server/runtime.server";

import type { Route } from "./+types/me";

export const loader = ({ request }: Route.LoaderArgs) => runPromise(loadAccount(request));
export const action = ({ request }: Route.ActionArgs) => runPromise(updateAccount(request));

export const meta = () => {
	return [{ title: "Your account | Ryot" }];
};

type AccountData = Route.ComponentProps["loaderData"];

const Notice = (props: { body: string; title: string }) => {
	const revalidator = useRevalidator();
	return (
		<div role="status" className="notice">
			<p>
				<b>{props.title}</b> {props.body}
			</p>
			<button
				type="button"
				className="btn btn-secondary"
				disabled={revalidator.state !== "idle"}
				onClick={() => void revalidator.revalidate()}
			>
				{revalidator.state === "idle" ? "Refresh" : "Refreshing…"}
			</button>
		</div>
	);
};

const AccountNotices = (props: { account: AccountData }) => (
	<>
		{props.account.isPurchaseInProgress ? (
			<Notice
				title="We're confirming your purchase."
				body="This can take a minute. Refresh to see your plan."
			/>
		) : null}
		{props.account.isCancelling ? (
			<Notice
				title="We're processing your cancellation."
				body="This can take a minute. Refresh to see the change."
			/>
		) : null}
	</>
);

const SignOut = () => (
	<Form method="POST" action={withQuery(".", { intent: "logout" })}>
		<button type="submit" className="btn btn-secondary">
			Sign out
		</button>
	</Form>
);

const PasswordReset = () => {
	const resetFetcher = useFetcher<typeof action>();
	const [isCopied, setIsCopied] = useState(false);
	const resetError =
		resetFetcher.data && "error" in resetFetcher.data ? resetFetcher.data.error : null;
	const resetLink = resetFetcher.data && "resetUrl" in resetFetcher.data ? resetFetcher.data : null;

	return (
		<div>
			<h3>Password</h3>
			<p>Create a one-time link to set a new password for your Ryot Cloud sign-in.</p>
			{resetLink ? (
				<>
					<div className="linkbox">
						<span>{resetLink.resetUrl}</span>
						<button
							type="button"
							className="btn btn-secondary"
							onClick={() => {
								void navigator.clipboard.writeText(resetLink.resetUrl);
								setIsCopied(true);
							}}
						>
							{isCopied ? "Copied" : "Copy"}
						</button>
					</div>
					<p className="small">Open it to set a new password for {resetLink.email}.</p>
				</>
			) : (
				<resetFetcher.Form
					method="POST"
					className="row-btns"
					action={withQuery(".", { intent: "generateResetLink" })}
				>
					<button
						type="submit"
						className="btn btn-secondary"
						disabled={resetFetcher.state !== "idle"}
					>
						{resetFetcher.state === "idle" ? "Create reset link" : "Creating…"}
					</button>
				</resetFetcher.Form>
			)}
			{resetError ? (
				<p role="alert" className="error">
					{resetError}
				</p>
			) : null}
		</div>
	);
};

const ProKey = (props: { email: string; isLegacy: boolean }) => {
	const keyFetcher = useFetcher<typeof action>();
	const [isConfirming, setIsConfirming] = useState(false);
	const isRegenerated =
		keyFetcher.state === "idle" && keyFetcher.data && "success" in keyFetcher.data;

	return (
		<div>
			<h3>Pro key</h3>
			<p>Your key was emailed to you. Make a new one if the old key was shared or lost.</p>
			{props.isLegacy ? (
				<p>
					<b>Make a new key after you update your server to Ryot v11.</b> Older keys stop working
					three months after v11 comes out.
				</p>
			) : null}
			{isConfirming ? (
				<>
					<p>
						<b>Regenerate your key?</b> The current key stops working straight away, and the new one
						is emailed to you.
					</p>
					<keyFetcher.Form
						method="POST"
						className="row-btns"
						onSubmit={() => setIsConfirming(false)}
						action={withQuery(".", { intent: "regenerateProKey" })}
					>
						<button type="submit" className="btn btn-danger">
							Regenerate key
						</button>
						<button
							type="button"
							className="btn btn-secondary"
							onClick={() => setIsConfirming(false)}
						>
							Keep current key
						</button>
					</keyFetcher.Form>
				</>
			) : (
				<div className="row-btns">
					<button
						type="button"
						className="btn btn-secondary"
						onClick={() => setIsConfirming(true)}
						disabled={keyFetcher.state !== "idle"}
					>
						{keyFetcher.state === "idle" ? "Regenerate key" : "Regenerating…"}
					</button>
				</div>
			)}
			{keyFetcher.data && "error" in keyFetcher.data ? (
				<p role="alert">{keyFetcher.data.error}</p>
			) : null}
			{isRegenerated ? (
				<p className="small">
					A new key is on its way to {props.email}. The old one no longer works.
				</p>
			) : null}
		</div>
	);
};

const CancelSubscription = (props: { purchaseId: string }) => {
	const cancelFetcher = useFetcher();
	const [isConfirming, setIsConfirming] = useState(false);

	return (
		<div>
			<h3>Subscription</h3>
			{isConfirming || cancelFetcher.state !== "idle" ? (
				<>
					<p>
						<b>Cancel your subscription?</b> Access to this plan stops when the cancellation goes
						through, usually within a minute.
					</p>
					<cancelFetcher.Form
						method="POST"
						className="row-btns"
						action={withQuery(".", { purchase: props.purchaseId, intent: "cancelSubscription" })}
					>
						<button
							type="submit"
							className="btn btn-danger"
							disabled={cancelFetcher.state !== "idle"}
						>
							{cancelFetcher.state === "idle" ? "Cancel subscription" : "Canceling…"}
						</button>
						<button
							type="button"
							className="btn btn-secondary"
							onClick={() => setIsConfirming(false)}
							disabled={cancelFetcher.state !== "idle"}
						>
							Keep my plan
						</button>
					</cancelFetcher.Form>
				</>
			) : (
				<div className="row-btns">
					<button type="button" className="btn btn-secondary" onClick={() => setIsConfirming(true)}>
						Cancel subscription
					</button>
				</div>
			)}
		</div>
	);
};

type Purchase = AccountData["customerDetails"]["purchases"][number];

const getPlanRows = (purchase: Purchase) => {
	const rows: [label: string, value: string][] = [["Plan", planLabels[purchase.planType]]];
	if (purchase.productType === "cloud") {
		rows.push(["Includes", "Hosting, backups and every Pro feature"]);
	}
	if (purchase.isSuspended) {
		rows.push(["Access", "Suspended"]);
	} else if (purchase.endsOn) {
		rows.push(["Ends", formatLongDate(purchase.endsOn)]);
	} else if (purchase.renewOn) {
		rows.push([purchase.isTrial ? "Trial ends" : "Renews", formatLongDate(purchase.renewOn)]);
	} else if (purchase.planType === "lifetime") {
		rows.push(["Renews", "Never"]);
	}
	return rows;
};

const AccountDetails = ({ account, purchase }: { purchase: Purchase; account: AccountData }) => {
	const { customerDetails } = account;
	const canCancel =
		!purchase.isCancelling &&
		purchase.linked &&
		!purchase.endsOn &&
		(purchase.planType === "monthly" || purchase.planType === "yearly");

	return (
		<section className="split" aria-label={productLabels[purchase.productType]}>
			<div className="plan-summary">
				<h2>{productLabels[purchase.productType]}</h2>
				<dl>
					{getPlanRows(purchase).map(([label, value]) => (
						<div key={label}>
							<dt>{label}</dt>
							<dd>{value}</dd>
						</div>
					))}
				</dl>
			</div>
			<div className="acts-list">
				{!purchase.linked ? (
					<p>Contact support to manage this purchase or add another plan.</p>
				) : null}
				{purchase.productType === "cloud" &&
				customerDetails.ryotUserId &&
				!customerDetails.oidcIssuerId ? (
					<PasswordReset />
				) : null}
				{purchase.productType === "self_hosted" && customerDetails.proKey ? (
					<ProKey email={customerDetails.email} isLegacy={customerDetails.proKey === "legacy"} />
				) : null}
				{canCancel ? <CancelSubscription purchaseId={purchase.id} /> : null}
			</div>
		</section>
	);
};

export default function Page() {
	const checkoutFetcher = useFetcher<typeof action>();
	const [paddle, setPaddle] = useState<Paddle>();
	const account = useLoaderData<typeof loader>();
	const { customerDetails } = account;
	const paddleCustomerId = customerDetails.paddleCustomerId;

	useEffect(() => {
		if (!paddle && account.prices.length > 0 && account.paymentProvider === "paddle") {
			Effect.runFork(
				Effect.promise(() =>
					initializePaddleForApplication(
						account.clientToken,
						account.isSandbox,
						account.customerDetails.paddleCustomerId,
					),
				).pipe(
					Effect.map((paddleInstance) => {
						if (paddleInstance) {
							paddleInstance.Update({
								eventCallback: (event) => {
									if (event.name === CheckoutEventNames.CHECKOUT_COMPLETED) {
										paddleInstance.Checkout.close();
										const formData = new FormData();
										formData.set("priceId", event.data?.items[0]?.price_id ?? "");
										void checkoutFetcher.submit(formData, {
											method: "POST",
											action: withQuery(".", { intent: "checkoutCompleted" }),
										});
									}
								},
							});
							setPaddle(paddleInstance);
						}
					}),
				),
			);
		}
	}, [
		paddle,
		checkoutFetcher,
		account.isSandbox,
		account.clientToken,
		account.paymentProvider,
		account.prices.length,
		account.customerDetails.paddleCustomerId,
	]);

	const checkout = checkoutFetcher.data;
	useEffect(() => {
		if (!checkout || !("transactionId" in checkout)) {
			return;
		}
		paddle?.Checkout.open({
			transactionId: checkout.transactionId,
			settings: paddleCustomerId ? { allowLogout: false } : undefined,

			customer: paddleCustomerId ? { id: paddleCustomerId } : { email: customerDetails.email },
		});
	}, [checkout, paddle, paddleCustomerId, customerDetails.email]);

	const isCheckoutReady = account.paymentProvider === "polar" || paddle !== undefined;

	return (
		<section className="page">
			<div className="wrap">
				<div className="page-head">
					<h1 className="page-title">
						{customerDetails.purchases.length ? "Your account" : "Choose a plan"}
					</h1>
					<p className="lede">
						You're signed in as <b>{customerDetails.email}</b>.
					</p>
				</div>
				<AccountNotices account={account} />
				{checkout && "error" in checkout ? <p role="alert">{checkout.error}</p> : null}
				{customerDetails.purchases.map((purchase) => (
					<AccountDetails key={purchase.id} account={account} purchase={purchase} />
				))}
				{account.prices.length ? (
					<PriceList
						isLoggedIn
						prices={account.prices}
						key={account.prices.map(({ type }) => type).join("-")}
						checkoutStatus={isCheckoutReady ? undefined : "Loading checkout…"}
						checkoutDisabled={checkoutFetcher.state !== "idle" || !isCheckoutReady}
						onChoose={(priceId) => {
							void checkoutFetcher.submit(
								{ priceId },
								{
									method: "POST",
									action: withQuery(".", {
										intent:
											account.paymentProvider === "polar" ? "checkoutPolar" : "checkoutPaddle",
									}),
								},
							);
						}}
					/>
				) : null}
				<div className="sign-out">
					<SignOut />
				</div>
			</div>
		</section>
	);
}
