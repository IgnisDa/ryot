import { Link, Text } from "react-email";

import Layout from "../layout";

const applicationLink = "https://app.ryot.io";

export type PurchaseCompleteEmailProps = {
	planType: string;
	renewOn?: string;
	details?:
		| { key: string; kind: "self_hosted" }
		| {
				kind: "cloud";
				auth:
					| { email: string; provider: "google" }
					| { username: string; provider: "password"; passwordChangeUrl: string };
		  };
};

const subject = "Thank you for buying Ryot!";

const PurchaseCompleteEmail = (props: PurchaseCompleteEmailProps) =>
	props.details ? (
		<Layout lang="en" dir="ltr" headingText={subject} previewText="Message from Ryot">
			<Text>
				You have successfully purchased a {props.planType} plan for Ryot Pro ({props.details.kind}).{" "}
				{props.renewOn ? `Your subscription will renew on ${props.renewOn}.` : null}
			</Text>
			<Text>
				{props.details.kind === "self_hosted" ? (
					<>
						Your Pro Key is <strong>{props.details.key}</strong>. Please follow{" "}
						<Link href="https://docs.ryot.io/self-hosting/pro-key.html#activate-pro">these</Link>{" "}
						instructions to install/upgrade Ryot with your key.
					</>
				) : (
					<>
						Your account has been created on <Link href={applicationLink}>{applicationLink}</Link>{" "}
						with{" "}
						{props.details.auth.provider === "google" ? (
							`Google using the email ${props.details.auth.email}. Please login to get started`
						) : (
							<>
								the username <strong>{props.details.auth.username}</strong>. Please{" "}
								<Link href={props.details.auth.passwordChangeUrl}>
									click here to set your password
								</Link>{" "}
								and then login to get started
							</>
						)}
						.
					</>
				)}
			</Text>
		</Layout>
	) : null;

PurchaseCompleteEmail.subject = subject;

export default PurchaseCompleteEmail;
