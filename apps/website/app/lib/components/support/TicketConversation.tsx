import { cn } from "@ryot/ts-utils";
import { ArrowLeft } from "lucide-react";
import { Form, Link, useFormAction, useNavigation } from "react-router";
import { withQuery } from "ufo";
import { Button } from "~/lib/components/ui/button";
import { Card } from "~/lib/components/ui/card";
import { Textarea } from "~/lib/components/ui/textarea";
import {
	FormattedDate,
	FormError,
	type TicketListItem,
	type TicketMessageItem,
	TicketStatusBadge,
	type TicketViewer,
} from "./shared";

type TicketConversationProps = {
	backHref: string;
	backLabel: string;
	viewer: TicketViewer;
	ticket: TicketListItem;
	error?: string | null;
	bodyMaxLength: number;
	messages: TicketMessageItem[];
};

const getAuthorLabel = (
	author: TicketViewer,
	viewer: TicketViewer,
	customerEmail: string,
) => {
	if (author === viewer) return "You";
	return author === "support" ? "Ryot Support" : customerEmail;
};

export function TicketConversation(props: TicketConversationProps) {
	const navigation = useNavigation();
	const formAction = useFormAction();

	const isClosed = props.ticket.status === "closed";
	const isSubmitting = navigation.state !== "idle";

	return (
		<div className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6">
			<Link
				to={props.backHref}
				className="mb-6 inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
			>
				<ArrowLeft className="h-4 w-4" />
				{props.backLabel}
			</Link>
			<div className="mb-6 flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-0">
					<p className="text-sm text-muted-foreground">
						Ticket #{props.ticket.ticketNumber}
						{props.viewer === "support"
							? ` · ${props.ticket.customerEmail}`
							: null}
					</p>
					<h1 className="break-words text-2xl font-semibold text-foreground">
						{props.ticket.subject}
					</h1>
				</div>
				<TicketStatusBadge status={props.ticket.status} viewer={props.viewer} />
			</div>
			<div className="space-y-4">
				{props.messages.map((message) => (
					<Card
						key={message.id}
						className={cn(
							"p-4",
							message.author === "support" && "border-primary/30 bg-primary/5",
						)}
					>
						<div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
							<span className="font-medium text-foreground">
								{getAuthorLabel(
									message.author,
									props.viewer,
									props.ticket.customerEmail,
								)}
							</span>
							<FormattedDate value={message.createdOn} />
						</div>
						<p className="whitespace-pre-wrap break-words text-sm text-foreground">
							{message.body}
						</p>
					</Card>
				))}
			</div>
			<Card className="mt-6 p-4">
				<Form
					method="POST"
					className="space-y-3"
					key={props.messages.length}
					action={withQuery(formAction, { intent: "reply" })}
				>
					<label htmlFor="ticket-reply" className="text-sm font-medium">
						{isClosed ? "Reply to reopen this ticket" : "Reply"}
					</label>
					<Textarea
						rows={5}
						required
						name="body"
						id="ticket-reply"
						maxLength={props.bodyMaxLength}
						placeholder="Write your reply..."
					/>
					<FormError error={props.error} />
					<div className="flex flex-wrap items-center justify-end gap-3">
						<Button
							type="submit"
							variant="outline"
							formNoValidate
							disabled={isSubmitting}
							formAction={withQuery(formAction, {
								intent: isClosed ? "reopen" : "close",
							})}
						>
							{isClosed ? "Reopen ticket" : "Close ticket"}
						</Button>
						<Button type="submit" disabled={isSubmitting}>
							{isSubmitting ? "Sending..." : "Send reply"}
						</Button>
					</div>
				</Form>
			</Card>
		</div>
	);
}
