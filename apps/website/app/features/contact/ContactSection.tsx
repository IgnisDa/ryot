import { Form } from "react-router";
import { withQuery } from "ufo";

import { TurnstileWidget } from "~/components/ui/turnstile";
import { discordUrl, githubUrl } from "~/lib/general";

type ContactSectionProps = {
	submitted: boolean;
	turnstileToken: string;
	turnstileSiteKey?: string;
	setTurnstileToken: (token: string) => void;
};

export const ContactSection = (props: ContactSectionProps) => (
	<aside id="contact" className="contact" aria-labelledby="contact-title">
		<h3 id="contact-title">Something else?</h3>
		{props.submitted ? (
			<p role="status">
				<b>Message sent.</b> We'll reply to the address you gave.
			</p>
		) : (
			<>
				<p className="small">
					Billing, bugs or a plugin idea. Messages go to the person who builds Ryot.
				</p>
				<Form method="POST" action={withQuery(".?index", { intent: "contactSubmission" })}>
					<label htmlFor="contact-email">Your email</label>
					<input required type="email" name="email" id="contact-email" autoComplete="email" />
					<label htmlFor="contact-message">Message</label>
					<textarea required name="message" id="contact-message" />
					{props.turnstileSiteKey ? (
						<TurnstileWidget
							siteKey={props.turnstileSiteKey}
							onSuccess={props.setTurnstileToken}
							onError={() => props.setTurnstileToken("")}
							onExpire={() => props.setTurnstileToken("")}
						/>
					) : null}
					<input type="hidden" name="turnstileToken" value={props.turnstileToken} />
					<button type="submit" className="btn btn-ink" disabled={!props.turnstileToken}>
						Send message
					</button>
				</Form>
			</>
		)}
		<p className="small">
			Or ask in <a href={discordUrl}>Discord</a>, or open an issue on <a href={githubUrl}>GitHub</a>
			.
		</p>
	</aside>
);
