import { OTPInput, OTPInputContext, REGEXP_ONLY_DIGITS } from "input-otp";
import { useContext } from "react";
import { Form, Link } from "react-router";
import { $path } from "safe-routes";
import { withQuery } from "ufo";

import { CardStack, IndexCardHead } from "~/components/IndexCard";
import { TurnstileWidget } from "~/components/ui/turnstile";
import type { ConfigData } from "~/lib/config";
import { demoUrl } from "~/lib/general";

type RegistrationSectionProps = {
	configData?: ConfigData;
	query: { email?: string };
	loginOtpTurnstileToken: string;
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

const CodeForm = (props: { email: string }) => (
	<Form
		method="POST"
		className="join-body"
		action={withQuery(".?index", { intent: "registerWithEmail" })}
	>
		<input readOnly name="email" type="hidden" value={props.email} />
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
		<div className="acts">
			<button type="submit" className="btn btn-ink">
				Verify code
			</button>
		</div>
	</Form>
);

const EmailForm = (props: RegistrationSectionProps) => (
	<>
		<Form
			method="POST"
			className="join-body"
			action={withQuery(".?index", { intent: "sendLoginCode" })}
		>
			<input type="hidden" name="turnstileToken" value={props.loginOtpTurnstileToken} />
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
					onSuccess={props.setLoginOtpTurnstileToken}
					siteKey={props.configData.turnstileSiteKey}
					onError={() => props.setLoginOtpTurnstileToken("")}
					onExpire={() => props.setLoginOtpTurnstileToken("")}
				/>
			) : null}
			<div className="acts">
				<button type="submit" className="btn btn-ink" disabled={!props.loginOtpTurnstileToken}>
					Email me a sign-in code
				</button>
				<button type="submit" form="google-sign-in" className="btn btn-line">
					Continue with Google
				</button>
			</div>
			<p className="fine">
				By signing up you agree to the <Link to={$path("/terms")}>terms</Link>.
			</p>
		</Form>
		<Form
			method="POST"
			id="google-sign-in"
			action={withQuery(".?index", { intent: "registerWithOidc" })}
		/>
	</>
);

const SignedIn = () => (
	<div className="join-body">
		<p>You're signed in.</p>
		<div className="acts">
			<Link to={$path("/me")} className="btn btn-ink">
				Go to your account
			</Link>
		</div>
	</div>
);

const RegistrationCard = (props: RegistrationSectionProps) => {
	if (props.configData?.isLoggedIn) {
		return <SignedIn />;
	}
	if (props.query.email) {
		return <CodeForm email={props.query.email} />;
	}
	return <EmailForm {...props} />;
};

export const RegistrationSection = (props: RegistrationSectionProps) => (
	<section id="start-here" className="closing">
		<div className="wrap">
			<div className="start">
				<div className="hero-copy">
					<h2>Start your free trial</h2>
					<p className="lede">
						Sign in with an email code or Google, then choose a Cloud plan or a self-hosted key.
						Cancel any time.
					</p>
					<p className="small">
						Prefer to look around first? <a href={demoUrl}>Try the demo</a>.
					</p>
				</div>
				<CardStack variant="join">
					<article className="card" aria-label="Sign-up card">
						<IndexCardHead
							call={"005.3\nRYO"}
							kind="Ryot account"
							title={props.configData?.isLoggedIn ? "Member" : "New member"}
						/>
						<RegistrationCard {...props} />
					</article>
				</CardStack>
			</div>
		</div>
	</section>
);
