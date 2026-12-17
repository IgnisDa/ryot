import { OTPInput, OTPInputContext, REGEXP_ONLY_DIGITS } from "input-otp";
import { useContext, useState } from "react";
import { Form, Link, useFetcher } from "react-router";
import { $path } from "safe-routes";
import { withQuery } from "ufo";

import { TurnstileWidget } from "~/components/ui/turnstile";
import type { ConfigData } from "~/lib/config";

type RegistrationSectionProps = {
	configData?: ConfigData;
	loginOtpTurnstileToken: string;
	query: { email?: string; redirectTo?: string };
	setLoginOtpTurnstileToken: (token: string) => void;
};

const otpSlots = [0, 1, 2, 3, 4, 5];

const OtpSlot = (props: { index: number }) => {
	const slot = useContext(OTPInputContext).slots[props.index];
	return (
		<span className="otp-slot" data-active={slot.isActive ? "" : undefined}>
			{slot.char}
			{slot.hasFakeCaret ? <span aria-hidden="true" className="otp-caret" /> : null}
		</span>
	);
};

const RedirectToInput = (props: { value?: string }) =>
	props.value ? <input type="hidden" name="redirectTo" value={props.value} /> : null;

const CodeForm = (props: { email: string; redirectTo?: string }) => {
	const fetcher = useFetcher<{ codeError: string }>();
	return (
		<fetcher.Form
			method="POST"
			className="join"
			action={withQuery(".?index", { intent: "registerWithEmail" })}
		>
			<input readOnly name="email" type="hidden" value={props.email} />
			<RedirectToInput value={props.redirectTo} />
			<label htmlFor="signup-code">Code sent to {props.email}</label>
			<OTPInput
				name="otpCode"
				id="signup-code"
				containerClassName="otp"
				maxLength={otpSlots.length}
				pattern={REGEXP_ONLY_DIGITS}
			>
				{otpSlots.map((index) => (
					<OtpSlot key={index} index={index} />
				))}
			</OTPInput>
			{fetcher.state === "idle" && fetcher.data?.codeError ? (
				<p role="alert" className="error">
					{fetcher.data.codeError}
				</p>
			) : null}
			<div className="acts">
				<button type="submit" className="btn btn-primary" disabled={fetcher.state !== "idle"}>
					{fetcher.state === "idle" ? "Verify code" : "Verifying…"}
				</button>
			</div>
		</fetcher.Form>
	);
};

const getSignInCheckStatus = (isFailed: boolean, isReady: boolean) => {
	if (isFailed) {
		return "Couldn't prepare sign-in. Reload the page to try again.";
	}
	return isReady ? null : "Preparing sign-in…";
};

const EmailForm = (props: RegistrationSectionProps) => {
	const [isCheckFailed, setIsCheckFailed] = useState(false);
	const checkStatus = getSignInCheckStatus(isCheckFailed, Boolean(props.loginOtpTurnstileToken));
	return (
		<>
			<Form
				method="POST"
				className="join"
				action={withQuery(".?index", { intent: "sendLoginCode" })}
			>
				<input type="hidden" name="turnstileToken" value={props.loginOtpTurnstileToken} />
				<RedirectToInput value={props.query.redirectTo} />
				<label htmlFor="signup-email">Email</label>
				<input
					required
					type="email"
					name="email"
					id="signup-email"
					autoComplete="email"
					placeholder="you@example.com"
				/>
				{props.configData ? (
					<TurnstileWidget
						siteKey={props.configData.turnstileSiteKey}
						onExpire={() => props.setLoginOtpTurnstileToken("")}
						onError={() => {
							setIsCheckFailed(true);
							props.setLoginOtpTurnstileToken("");
						}}
						onSuccess={(token) => {
							setIsCheckFailed(false);
							props.setLoginOtpTurnstileToken(token);
						}}
					/>
				) : null}
				<div className="acts">
					<button
						type="submit"
						className="btn btn-primary"
						disabled={!props.loginOtpTurnstileToken}
						aria-describedby={checkStatus ? "sign-in-check" : undefined}
					>
						Email me a sign-in code
					</button>
					<button type="submit" form="google-sign-in" className="btn btn-secondary">
						Continue with Google
					</button>
				</div>
				{checkStatus ? (
					<p role="status" id="sign-in-check" className={isCheckFailed ? "error" : "fine"}>
						{checkStatus}
					</p>
				) : null}
				<p className="fine">
					By signing up you agree to the <Link to={$path("/terms")}>terms</Link>.
				</p>
			</Form>
			<Form
				method="POST"
				id="google-sign-in"
				action={withQuery(".?index", { intent: "registerWithOidc" })}
			>
				<RedirectToInput value={props.query.redirectTo} />
			</Form>
		</>
	);
};

const SignedIn = (props: { redirectTo?: string }) => (
	<div className="join">
		<p>You're signed in.</p>
		<div className="acts">
			<Link className="btn btn-primary" to={props.redirectTo ?? $path("/me")}>
				{props.redirectTo ? "Continue" : "Go to your account"}
			</Link>
		</div>
	</div>
);

const RegistrationForm = (props: RegistrationSectionProps) => {
	if (props.configData?.isLoggedIn && !props.query.redirectTo?.startsWith("/delete-account")) {
		return <SignedIn redirectTo={props.query.redirectTo} />;
	}
	if (props.query.email) {
		return <CodeForm email={props.query.email} redirectTo={props.query.redirectTo} />;
	}
	return <EmailForm {...props} />;
};

export const RegistrationSection = (props: RegistrationSectionProps) => (
	<section id="start-here">
		<div className="wrap">
			<div className="start">
				{props.query.redirectTo ? (
					<div className="copy">
						<h2>Sign in to continue</h2>
						<p className="lede">
							Sign in with an email code or Google. You'll go straight back to the page you were on.
						</p>
					</div>
				) : (
					<div className="copy">
						<h2>Start your free trial</h2>
						<p className="lede">
							Sign in with an email code or Google, then choose Ryot Cloud or a Pro key for your own
							server. Cancel any time.
						</p>
					</div>
				)}
				<RegistrationForm {...props} />
			</div>
		</div>
	</section>
);
