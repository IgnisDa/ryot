import { Text } from "react-email";

import Layout from "../layout";

type LoginCodeEmailProps = { code: string };

const subject = "Your Ryot sign-in code";

const LoginCodeEmail = (props: LoginCodeEmailProps) => (
	<Layout
		lang="en"
		dir="ltr"
		headingText={subject}
		previewText={`Your sign-in code is ${props.code}`}
	>
		<Text>
			Enter <strong>{props.code}</strong> on ryot.io to sign in. If you didn't ask for this, ignore
			this email.
		</Text>
	</Layout>
);

LoginCodeEmail.subject = subject;

export default LoginCodeEmail;
