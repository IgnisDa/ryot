import { Fragment } from "react";
import { Button, Section, Text } from "react-email";

import Layout from "../layout";

type TicketNotificationEmailProps = {
	intro: string;
	message: string;
	ticketUrl: string;
	headingText: string;
};

const toLines = (message?: string) =>
	(message ?? "").split(/\r?\n/).map((text, position) => ({ text, id: position }));

const TicketNotificationEmail = (props: TicketNotificationEmailProps) => (
	<Layout lang="en" dir="ltr" previewText={props.intro} headingText={props.headingText}>
		<Text>{props.intro}</Text>
		<Section className="rounded-lg bg-[#f4f5f7] px-4">
			<Text>
				{toLines(props.message).map((line) => (
					<Fragment key={line.id}>
						{line.id > 0 ? <br /> : null}
						{line.text}
					</Fragment>
				))}
			</Text>
		</Section>
		<Section className="pt-6">
			<Button
				href={props.ticketUrl}
				className="rounded-md bg-[#18181b] px-5 py-3 text-sm text-white"
			>
				View and reply on ryot.io
			</Button>
		</Section>
		<Text className="text-xs text-[#8a8f98]">
			Replies to this email are not monitored. Please respond using the link above.
		</Text>
	</Layout>
);

TicketNotificationEmail.PreviewProps = {
	headingText: "New reply on ticket #42",
	ticketUrl: "https://ryot.io/support/42",
	message: "Could you share the logs from the integration page?",
	intro: "Ryot support replied to your ticket “Cannot connect Jellyfin”.",
} satisfies TicketNotificationEmailProps;

export default TicketNotificationEmail;
