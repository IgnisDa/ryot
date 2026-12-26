import { Button, Section, Text } from "react-email";

import Layout from "../layout";

type TicketNotificationEmailProps = { intro: string; ticketUrl: string; headingText: string };

const TicketNotificationEmail = (props: TicketNotificationEmailProps) => (
	<Layout lang="en" dir="ltr" previewText={props.intro} headingText={props.headingText}>
		<Text>{props.intro}</Text>
		<Section className="pt-6">
			<Button
				href={props.ticketUrl}
				className="rounded-md bg-ember px-5 py-3 text-sm font-semibold text-ember-ink"
			>
				Reply on ryot.io
			</Button>
		</Section>
		<Text className="text-xs text-muted">Replies to this email aren't read.</Text>
	</Layout>
);

TicketNotificationEmail.PreviewProps = {
	headingText: "New reply on ticket #42",
	ticketUrl: "https://ryot.io/support/42",
	intro: "Ryot support replied to your ticket.",
} satisfies TicketNotificationEmailProps;

export default TicketNotificationEmail;
