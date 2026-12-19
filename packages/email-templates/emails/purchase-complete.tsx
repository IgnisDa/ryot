import { Link, Text } from "react-email";

import Layout from "../layout";

const applicationLink = "https://app.ryot.io";
const proKeyGuideLink = "https://docs.ryot.io/self-hosting/pro-key.html#activate-pro";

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

type PurchaseKind = NonNullable<PurchaseCompleteEmailProps["details"]>["kind"];

const subject = (kind: PurchaseKind) =>
	kind === "self_hosted" ? "Your Ryot Pro purchase" : "Your Ryot Cloud plan";

const PurchaseCompleteEmail = (props: PurchaseCompleteEmailProps) => {
	if (!props.details) {
		return null;
	}
	const purchase =
		props.details.kind === "self_hosted"
			? `Your ${props.planType} Ryot Pro key for your own server is ready.`
			: `Your Ryot Cloud ${props.planType} plan is active.`;
	const summary = props.renewOn ? `${purchase} It renews on ${props.renewOn}.` : purchase;
	return (
		<Layout lang="en" dir="ltr" previewText={summary} headingText={subject(props.details.kind)}>
			<Text>{summary}</Text>
			<Text>
				{props.details.kind === "self_hosted" ? (
					<>
						Your key is <strong>{props.details.key}</strong>. Activate it using the{" "}
						<Link href={proKeyGuideLink} className="text-link underline">
							Pro key guide
						</Link>
						.
					</>
				) : (
					<>
						Your account is ready at{" "}
						<Link href={applicationLink} className="text-link underline">
							{applicationLink}
						</Link>
						{props.details.auth.provider === "google" ? (
							`. Sign in with Google using ${props.details.auth.email}.`
						) : (
							<>
								{" "}
								with the username <strong>{props.details.auth.username}</strong>.{" "}
								<Link className="text-link underline" href={props.details.auth.passwordChangeUrl}>
									Set your password
								</Link>
								, then sign in.
							</>
						)}
					</>
				)}
			</Text>
		</Layout>
	);
};

PurchaseCompleteEmail.subject = subject;

export default PurchaseCompleteEmail;
