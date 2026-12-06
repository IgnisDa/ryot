import { Form, Link, useFormAction, useNavigation } from "react-router";
import { withQuery } from "ufo";

import { CardStack, IndexCard } from "~/components/IndexCard";
import type { TTicketMessageAuthors } from "~/drizzle/schema.server";

import { ticketBodyMaxLength } from "./limits";
import { FormattedDate, FormError, getStatusLabel, TicketStatusTag } from "./TicketMeta";
import type { TicketThread } from "./tickets.server";

type TicketConversationProps = TicketThread & {
	error?: string;
	backHref: string;
	viewer: TTicketMessageAuthors;
};

const getAuthorLabel = (
	author: TTicketMessageAuthors,
	viewer: TTicketMessageAuthors,
	customerEmail: string,
) => {
	if (author === viewer) {
		return "You";
	}
	return author === "support" ? "Ryot support" : customerEmail;
};

export const TicketConversation = (props: TicketConversationProps) => {
	const navigation = useNavigation();
	const formAction = useFormAction();
	const isClosed = props.ticket.status === "closed";
	const isSubmitting = navigation.state !== "idle";

	return (
		<section className="page">
			<div className="wrap">
				<Link className="back" to={props.backHref}>
					← All tickets
				</Link>
				<div className="page-head ticket-head">
					<p className="ticket-no">
						Ticket #{props.ticket.ticketNumber}
						{props.viewer === "support" ? ` · ${props.ticket.customerEmail}` : null}
					</p>
					<h1 className="ticket-title">{props.ticket.subject}</h1>
					<div>
						<TicketStatusTag viewer={props.viewer} status={props.ticket.status} />
					</div>
				</div>
				<div className="split">
					<div className="thread">
						{props.messages.map((message) => (
							<article className="msg" key={message.id} data-author={message.author}>
								<header>
									<b>{getAuthorLabel(message.author, props.viewer, props.ticket.customerEmail)}</b>
									<FormattedDate value={message.createdOn} />
								</header>
								<p>{message.body}</p>
							</article>
						))}
						<Form
							method="POST"
							className="panel"
							key={props.messages.length}
							action={withQuery(formAction, { intent: "reply" })}
						>
							<label htmlFor="ticket-reply">
								{isClosed ? "Reply to reopen this ticket" : "Reply"}
							</label>
							<textarea
								required
								rows={5}
								name="body"
								id="ticket-reply"
								maxLength={ticketBodyMaxLength}
							/>
							<FormError error={props.error} />
							<div className="row-btns">
								<button type="submit" className="btn btn-ink" disabled={isSubmitting}>
									{isSubmitting ? "Sending…" : "Send reply"}
								</button>
								<button
									type="submit"
									formNoValidate
									disabled={isSubmitting}
									className="btn btn-line"
									formAction={withQuery(formAction, { intent: isClosed ? "reopen" : "close" })}
								>
									{isClosed ? "Reopen ticket" : "Close ticket"}
								</button>
							</div>
						</Form>
					</div>
					<CardStack variant="on-page">
						<IndexCard
							kind="Support ticket"
							label="Ticket details"
							call={`#${props.ticket.ticketNumber}`}
							title={getStatusLabel(props.ticket.status, props.viewer)}
							rows={[
								["Opened", <FormattedDate key="opened" value={props.ticket.createdOn} />],
								["Updated", <FormattedDate key="updated" value={props.ticket.updatedOn} />],
								["Messages", String(props.messages.length)],
								...(props.viewer === "support"
									? [["Customer", props.ticket.customerEmail] as const]
									: []),
							]}
						/>
					</CardStack>
				</div>
			</div>
		</section>
	);
};
