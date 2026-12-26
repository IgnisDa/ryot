import { Link } from "react-router";

import type { TTicketMessageAuthors } from "~/drizzle/schema.server";

import { ticketProductLabels } from "./limits";
import { FormattedDate, TicketStatusTag } from "./TicketMeta";
import type { TicketSummary } from "./tickets.server";

type TicketListProps = {
	emptyMessage: string;
	tickets: TicketSummary[];
	viewer: TTicketMessageAuthors;
	getHref: (ticketNumber: string) => string;
};

export const TicketList = (props: TicketListProps) =>
	props.tickets.length === 0 ? (
		<p className="tickets-empty">{props.emptyMessage}</p>
	) : (
		<ul className="tickets">
			{props.tickets.map((ticket) => (
				<li key={ticket.id}>
					<Link to={props.getHref(String(ticket.ticketNumber))}>
						<span className="ticket-no">#{ticket.ticketNumber}</span>
						<span className="ticket-subject">{ticket.subject}</span>
						<TicketStatusTag viewer={props.viewer} status={ticket.status} />
						<span className="ticket-meta">
							<span>{ticketProductLabels[ticket.productType]}</span>
							{props.viewer === "support" ? <span>{ticket.customerEmail}</span> : null}
							<span>
								Updated <FormattedDate value={ticket.updatedOn} />
							</span>
						</span>
					</Link>
				</li>
			))}
		</ul>
	);
