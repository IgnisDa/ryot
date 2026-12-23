import { OTPInput, OTPInputContext, REGEXP_ONLY_DIGITS } from "input-otp";
import { useContext, useEffect, useRef, useState } from "react";
import { Form, Link, useFetcher, useNavigation } from "react-router";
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

const EmailForm = (props: RegistrationSectionProps) => {
	const [isCheckFailed, setIsCheckFailed] = useState(false);
	const [isWaitingForCheck, setIsWaitingForCheck] = useState(false);
	const formRef = useRef<HTMLFormElement>(null);
	const navigation = useNavigation();
	const token = props.loginOtpTurnstileToken;
	const isSending = isWaitingForCheck || Boolean(navigation.formData?.has("turnstileToken"));

	useEffect(() => {
		if (isWaitingForCheck && token) {
			formRef.current?.requestSubmit();
		}
	}, [token, isWaitingForCheck]);

	return (
		<>
			<Form
				ref={formRef}
				method="POST"
				className="join"
				action={withQuery(".?index", { intent: "sendLoginCode" })}
				onSubmit={(event) => {
					if (!token) {
						event.preventDefault();
					}
					setIsWaitingForCheck(!token && !isCheckFailed);
				}}
			>
				<input type="hidden" value={token} name="turnstileToken" />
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
						onSuccess={(newToken) => {
							setIsCheckFailed(false);
							props.setLoginOtpTurnstileToken(newToken);
						}}
						onError={() => {
							setIsCheckFailed(true);
							setIsWaitingForCheck(false);
							props.setLoginOtpTurnstileToken("");
						}}
					/>
				) : null}
				<div className="acts">
					<button
						type="submit"
						className="btn btn-primary"
						disabled={!props.configData || isSending}
						aria-describedby={isCheckFailed ? "sign-in-check" : undefined}
					>
						{isSending ? "Sending…" : "Email me a sign-in code"}
					</button>
					<button type="submit" form="google-sign-in" className="btn btn-secondary">
						Continue with Google
					</button>
				</div>
				{isCheckFailed ? (
					<p role="alert" className="error" id="sign-in-check">
						Couldn't check that you're not a robot. Reload the page to try again.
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
						<p className="lede">Use an email code or Google.</p>
					</div>
				) : (
					<div className="copy">
						<h2>Create your account</h2>
						<p className="lede">
							Sign in with an email code or Google. Then start a free trial of Ryot Cloud, or buy a
							Pro key for your own server. Cancel any time.
						</p>
					</div>
				)}
				<RegistrationForm {...props} />
			</div>
		</div>
	</section>
);
