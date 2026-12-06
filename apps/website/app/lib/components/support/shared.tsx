import { cn } from "@ryot/ts-utils";

export const panelClassName =
	"rounded-lg border border-border bg-card text-card-foreground shadow-xs";

export type TicketViewer = "customer" | "support";

export type TicketStatus = "awaiting_support" | "awaiting_customer" | "closed";

export type TicketListItem = {
	id: string;
	subject: string;
	updatedOn: Date;
	ticketNumber: number;
	status: TicketStatus;
	customerEmail: string;
};

export type TicketMessageItem = {
	id: string;
	body: string;
	createdOn: Date;
	author: TicketViewer;
};

const statusLabels: Record<TicketViewer, Record<TicketStatus, string>> = {
	customer: {
		closed: "Closed",
		awaiting_customer: "Awaiting your reply",
		awaiting_support: "Awaiting support",
	},
	support: {
		closed: "Closed",
		awaiting_support: "Needs reply",
		awaiting_customer: "Awaiting customer",
	},
};

const statusClasses: Record<TicketStatus, string> = {
	closed: "border-border bg-muted text-muted-foreground",
	awaiting_customer: "border-sky-200 bg-sky-50 text-sky-800",
	awaiting_support: "border-amber-200 bg-amber-50 text-amber-800",
};

export function TicketStatusBadge(props: {
	status: TicketStatus;
	viewer: TicketViewer;
}) {
	return (
		<span
			className={cn(
				"inline-flex shrink-0 items-center rounded-md border px-2 py-0.5 text-xs font-medium whitespace-nowrap",
				statusClasses[props.status],
			)}
		>
			{statusLabels[props.viewer][props.status]}
		</span>
	);
}

export function FormattedDate(props: { value: Date }) {
	const date = new Date(props.value);
	return (
		<time suppressHydrationWarning dateTime={date.toISOString()}>
			{date.toLocaleString(undefined, {
				dateStyle: "medium",
				timeStyle: "short",
			})}
		</time>
	);
}

export function FormError(props: { error?: string | null }) {
	if (!props.error) return null;
	return (
		<p
			role="alert"
			className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
		>
			{props.error}
		</p>
	);
}
