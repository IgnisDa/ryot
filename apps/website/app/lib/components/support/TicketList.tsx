import { cn } from "@ryot/ts-utils";
import { ChevronRight } from "lucide-react";
import { Link } from "react-router";
import {
	FormattedDate,
	panelClassName,
	type TicketListItem,
	TicketStatusBadge,
	type TicketViewer,
} from "./shared";

type TicketListProps = {
	viewer: TicketViewer;
	emptyMessage: string;
	tickets: TicketListItem[];
	getHref: (ticketNumber: number) => string;
};

export function TicketList(props: TicketListProps) {
	if (props.tickets.length === 0)
		return (
			<div
				className={cn(
					panelClassName,
					"p-8 text-center text-sm text-muted-foreground",
				)}
			>
				{props.emptyMessage}
			</div>
		);

	return (
		<div
			className={cn(panelClassName, "divide-y divide-border overflow-hidden")}
		>
			{props.tickets.map((ticket) => (
				<Link
					key={ticket.id}
					to={props.getHref(ticket.ticketNumber)}
					className="flex items-center gap-4 px-4 py-3 transition-colors hover:bg-muted/50"
				>
					<div className="min-w-0 flex-1">
						<div className="flex flex-wrap items-center gap-2">
							<span className="text-sm text-muted-foreground">
								#{ticket.ticketNumber}
							</span>
							<span className="truncate font-medium text-foreground">
								{ticket.subject}
							</span>
						</div>
						<div className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
							{props.viewer === "support" ? (
								<span>{ticket.customerEmail}</span>
							) : null}
							<span>
								Updated <FormattedDate value={ticket.updatedOn} />
							</span>
						</div>
					</div>
					<TicketStatusBadge status={ticket.status} viewer={props.viewer} />
					<ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
				</Link>
			))}
		</div>
	);
}
