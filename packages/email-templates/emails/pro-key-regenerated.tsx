import { Link, Text } from "react-email";

import Layout from "../layout";

const proKeyGuideLink = "https://docs.ryot.io/self-hosting/pro-key.html#activate-pro";

type ProKeyRegeneratedEmailProps = { proKey: string };

const subject = "Your new Ryot Pro key";

const ProKeyRegeneratedEmail = (props: ProKeyRegeneratedEmailProps) => (
	<Layout
		lang="en"
		dir="ltr"
		headingText={subject}
		previewText="Your previous key no longer works."
	>
		<Text>
			Your previous key no longer works. Your new key is <strong>{props.proKey}</strong>.
		</Text>
		<Text>
			Activate it using the{" "}
			<Link href={proKeyGuideLink} className="text-link underline">
				Pro key guide
			</Link>
			.
		</Text>
	</Layout>
);

ProKeyRegeneratedEmail.subject = subject;

export default ProKeyRegeneratedEmail;
