import { CheckoutEventNames, type Paddle } from "@paddle/paddle-js";
import { Effect } from "effect";
import { useEffect, useState } from "react";
import { Form, Link, useFetcher, useLoaderData, useRevalidator } from "react-router";
import { $path } from "safe-routes";
import { withQuery } from "ufo";

import { CardStack, IndexCard, type IndexCardRow } from "~/components/IndexCard";
import { loadAccount, updateAccount } from "~/features/account/account.server";
import { planLabels, PriceList, productLabels } from "~/features/billing/Pricing";
import { initializePaddleForApplication } from "~/lib/general";
import type { PaddleCustomData } from "~/server/config.server";
import { runPromise } from "~/server/runtime.server";

import type { Route } from "./+types/me";

export const loader = ({ request }: Route.LoaderArgs) => runPromise(loadAccount(request));
export const action = ({ request }: Route.ActionArgs) => runPromise(updateAccount(request));

export const meta = () => {
	return [{ title: "Your account | Ryot" }];
};

type AccountData = Route.ComponentProps["loaderData"];

const formatDate = (date: string) =>
	new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", dateStyle: "long" }).format(
		new Date(`${date}T00:00:00Z`),
	);

const Notice = (props: { body: string; title: string }) => {
	const revalidator = useRevalidator();
	return (
		<div role="status" className="notice">
			<p>
				<b>{props.title}</b> {props.body}
			</p>
			<button
				type="button"
				className="btn btn-ink"
				disabled={revalidator.state !== "idle"}
				onClick={() => void revalidator.revalidate()}
			>
				Refresh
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
		<button type="submit" className="btn btn-line">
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
							className="btn btn-ink"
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
					<button type="submit" className="btn btn-line" disabled={resetFetcher.state !== "idle"}>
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

const ProKey = (props: { email: string }) => {
	const keyFetcher = useFetcher<typeof action>();
	const [isConfirming, setIsConfirming] = useState(false);
	const isRegenerated = keyFetcher.state === "idle" && keyFetcher.data !== undefined;

	return (
		<div>
			<h3>Pro key</h3>
			<p>Your key was emailed to you. Make a new one if the old key was shared or lost.</p>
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
						action={withQuery(".", { intent: "regenerateUnkeyKey" })}
					>
						<button type="submit" className="btn btn-ink">
							Regenerate key
						</button>
						<button type="button" className="btn btn-line" onClick={() => setIsConfirming(false)}>
							Keep current key
						</button>
					</keyFetcher.Form>
				</>
			) : (
				<div className="row-btns">
					<button
						type="button"
						className="btn btn-line"
						onClick={() => setIsConfirming(true)}
						disabled={keyFetcher.state !== "idle"}
					>
						{keyFetcher.state === "idle" ? "Regenerate key" : "Regenerating…"}
					</button>
				</div>
			)}
			{isRegenerated ? (
				<p className="small">
					A new key is on its way to {props.email}. The old one no longer works.
				</p>
			) : null}
		</div>
	);
};

const CancelSubscription = () => {
	const cancelFetcher = useFetcher();
	const [isConfirming, setIsConfirming] = useState(false);

	return (
		<div>
			<h3>Subscription</h3>
			<p>Cancel any time. Pro features stop once the cancellation goes through.</p>
			{isConfirming || cancelFetcher.state !== "idle" ? (
				<>
					<p>
						<b>Cancel your subscription?</b> You'll lose Pro features straight away.
					</p>
					<cancelFetcher.Form
						method="POST"
						className="row-btns"
						action={withQuery(".", { intent: "cancelSubscription" })}
					>
						<button type="submit" className="btn btn-ink" disabled={cancelFetcher.state !== "idle"}>
							{cancelFetcher.state === "idle" ? "Cancel subscription" : "Cancelling…"}
						</button>
						<button
							type="button"
							className="btn btn-line"
							onClick={() => setIsConfirming(false)}
							disabled={cancelFetcher.state !== "idle"}
						>
							Keep my plan
						</button>
					</cancelFetcher.Form>
				</>
			) : (
				<div className="row-btns">
					<button type="button" className="btn btn-line" onClick={() => setIsConfirming(true)}>
						Cancel subscription
					</button>
				</div>
			)}
		</div>
	);
};

const getPlanRows = (account: AccountData) => {
	const { customerDetails } = account;
	const rows: IndexCardRow[] = [];
	if (customerDetails.planType) {
		rows.push(["Plan", planLabels[customerDetails.planType]]);
	}
	if (customerDetails.productType === "cloud") {
		rows.push(["Includes", "Hosting, backups and every Pro feature"]);
	}
	if (account.renewOn) {
		rows.push(["Renews", formatDate(account.renewOn)]);
	} else if (customerDetails.planType === "lifetime") {
		rows.push(["Renews", "Never, it's a lifetime key"]);
	}
	if (customerDetails.ryotUserId) {
		rows.push(["User ID", customerDetails.ryotUserId]);
	}
	if (customerDetails.unkeyKeyId) {
		rows.push(["Key ID", customerDetails.unkeyKeyId], ["Key", "Emailed to you"]);
	}
	return rows;
};

const AccountDetails = (props: { account: AccountData }) => {
	const { customerDetails } = props.account;
	const canCancel =
		!props.account.isCancelling &&
		(customerDetails.planType === "monthly" || customerDetails.planType === "yearly");

	return (
		<section className="page">
			<div className="wrap">
				<div className="page-head">
					<h1 className="page-title">Your account</h1>
					<p className="lede">
						Signed in as <b>{customerDetails.email}</b>.
					</p>
				</div>
				<AccountNotices account={props.account} />
				<div className="split">
					<CardStack variant="on-page">
						<IndexCard
							label="Your plan"
							call={"005.3\nRYO"}
							title={customerDetails.email}
							rows={getPlanRows(props.account)}
							kind={customerDetails.productType ? productLabels[customerDetails.productType] : ""}
						/>
					</CardStack>
					<div className="acts-list">
						{customerDetails.ryotUserId && !customerDetails.oidcIssuerId ? <PasswordReset /> : null}
						{customerDetails.unkeyKeyId ? <ProKey email={customerDetails.email} /> : null}
						{canCancel ? <CancelSubscription /> : null}
						<div>
							<SignOut />
						</div>
					</div>
				</div>
			</div>
		</section>
	);
};

export default function Page() {
	const checkoutFetcher = useFetcher();
	const [paddle, setPaddle] = useState<Paddle>();
	const account = useLoaderData<typeof loader>();
	const { customerDetails } = account;
	const paddleCustomerId = customerDetails.paddleCustomerId;

	useEffect(() => {
		if (!paddle && account.paymentProvider === "paddle") {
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
										void checkoutFetcher.submit(formData, {
											method: "POST",
											action: withQuery(".", { intent: "checkoutPaddle" }),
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
		account.customerDetails.paddleCustomerId,
	]);

	if (customerDetails.planType && customerDetails.productType) {
		return <AccountDetails account={account} />;
	}

	const isCheckoutReady = account.paymentProvider === "polar" || paddle !== undefined;

	return (
		<section className="page">
			<div className="wrap">
				<div className="page-head">
					<h1 className="page-title">Choose a plan</h1>
					<p className="lede">
						You're signed in as <b>{customerDetails.email}</b>. Cloud plans include hosting and
						every Pro feature. A self-hosted key turns on Pro on your own server.
					</p>
				</div>
				<AccountNotices account={account} />
				<PriceList
					isLoggedIn
					prices={account.prices}
					checkoutDisabled={!isCheckoutReady || Boolean(account.isPurchaseInProgress)}
					onChoose={(priceId, productType, planType) => {
						if (account.paymentProvider === "polar") {
							const formData = new FormData();
							formData.append("planType", planType);
							formData.append("productType", productType);
							void checkoutFetcher.submit(formData, {
								method: "POST",
								action: withQuery(".", { intent: "checkoutPolar" }),
							});
							return;
						}

						paddle?.Checkout.open({
							items: [{ priceId, quantity: 1 }],
							settings: paddleCustomerId ? { allowLogout: false } : undefined,
							customData: { customerId: customerDetails.id } satisfies PaddleCustomData,
							customer: paddleCustomerId
								? { id: paddleCustomerId }
								: { email: customerDetails.email },
						});
					}}
				/>
				<p className="small after-prices">
					Prices are in US dollars, before tax, and your rate is covered by the{" "}
					<Link to={$path("/pricing-promise")}>pricing promise</Link>.
				</p>
				<div className="sign-out">
					<SignOut />
				</div>
			</div>
		</section>
	);
}
