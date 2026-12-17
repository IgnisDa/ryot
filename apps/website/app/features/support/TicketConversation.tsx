import { Form, Link, useFormAction, useNavigation } from "react-router";
import { withQuery } from "ufo";

import type { TTicketMessageAuthors } from "~/drizzle/schema.server";

import { ticketBodyMaxLength, ticketProductLabels } from "./limits";
import { FormattedDate, FormError, TicketStatusTag } from "./TicketMeta";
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
					All tickets
				</Link>
				<div className="page-head ticket-head">
					<h1 className="ticket-title">{props.ticket.subject}</h1>
					<div>
						<TicketStatusTag viewer={props.viewer} status={props.ticket.status} />
					</div>
					<dl className="ticket-facts">
						<div>
							<dt>Product</dt>
							<dd>{ticketProductLabels[props.ticket.productType]}</dd>
						</div>
						<div>
							<dt>Ticket</dt>
							<dd>#{props.ticket.ticketNumber}</dd>
						</div>
						{props.viewer === "support" ? (
							<div>
								<dt>Customer</dt>
								<dd>{props.ticket.customerEmail}</dd>
							</div>
						) : null}
						<div>
							<dt>Opened</dt>
							<dd>
								<FormattedDate value={props.ticket.createdOn} />
							</dd>
						</div>
						<div>
							<dt>Updated</dt>
							<dd>
								<FormattedDate value={props.ticket.updatedOn} />
							</dd>
						</div>
					</dl>
				</div>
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
							<button type="submit" disabled={isSubmitting} className="btn btn-primary">
								{isSubmitting ? "Sending…" : "Send reply"}
							</button>
							<button
								type="submit"
								formNoValidate
								disabled={isSubmitting}
								className="btn btn-secondary"
								formAction={withQuery(formAction, { intent: isClosed ? "reopen" : "close" })}
							>
								{isClosed ? "Reopen ticket" : "Close ticket"}
							</button>
						</div>
					</Form>
				</div>
			</div>
		</section>
	);
};
