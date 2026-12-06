import type { TTicketMessageAuthors, TTicketStatuses } from "~/drizzle/schema.server";

const statusLabels: Record<TTicketMessageAuthors, Record<TTicketStatuses, string>> = {
	support: {
		closed: "Closed",
		awaiting_support: "Needs reply",
		awaiting_customer: "Awaiting customer",
	},
	customer: {
		closed: "Closed",
		awaiting_support: "Awaiting support",
		awaiting_customer: "Awaiting your reply",
	},
};

const getStatusTone = (status: TTicketStatuses, viewer: TTicketMessageAuthors) => {
	if (status === "closed") {
		return "done";
	}
	return status === `awaiting_${viewer}` ? "act" : "wait";
};

export const getStatusLabel = (status: TTicketStatuses, viewer: TTicketMessageAuthors) =>
	statusLabels[viewer][status];

export const TicketStatusTag = (props: {
	status: TTicketStatuses;
	viewer: TTicketMessageAuthors;
}) => (
	<span className="status" data-tone={getStatusTone(props.status, props.viewer)}>
		{getStatusLabel(props.status, props.viewer)}
	</span>
);

export const FormattedDate = (props: { value: Date }) => {
	const date = new Date(props.value);
	return (
		<time suppressHydrationWarning dateTime={date.toISOString()}>
			{date.toLocaleString(undefined, { timeStyle: "short", dateStyle: "medium" })}
		</time>
	);
};

export const FormError = (props: { error?: string }) =>
	props.error ? (
		<p role="alert" className="error">
			{props.error}
		</p>
	) : null;
