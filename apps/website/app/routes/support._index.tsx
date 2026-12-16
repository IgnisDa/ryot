import { Effect } from "effect";
import { Form, useActionData, useNavigation } from "react-router";
import { $path } from "safe-routes";

import { ticketBodyMaxLength, ticketSubjectMaxLength } from "~/features/support/limits";
import { TicketList } from "~/features/support/TicketList";
import { FormError } from "~/features/support/TicketMeta";
import {
	listTickets,
	openTicket,
	recoverTicketInput,
	requireCustomer,
} from "~/features/support/tickets.server";
import { runPromise } from "~/server/runtime.server";

import type { Route } from "./+types/support._index";

export const meta = () => [{ title: "Support | Ryot" }];

export const loader = ({ request }: Route.LoaderArgs) =>
	runPromise(
		Effect.gen(function* () {
			const account = yield* requireCustomer(request, $path("/support"));
			const tickets = yield* listTickets({ customerId: account.id });
			return { tickets, email: account.email };
		}),
	);

export const action = ({ request }: Route.ActionArgs) =>
	runPromise(recoverTicketInput(openTicket(request)));

export default function Page(props: Route.ComponentProps) {
	const navigation = useNavigation();
	const actionData = useActionData<typeof action>();
	const isSubmitting = navigation.state !== "idle";

	return (
		<section className="page">
			<div className="wrap">
				<div className="page-head">
					<h1 className="page-title">Support</h1>
					<p className="lede">
						Signed in as <b>{props.loaderData.email}</b>. We'll email you whenever there's a reply,
						and you can answer here.
					</p>
				</div>
				<div className="split">
					<div>
						<h3>Your tickets</h3>
						<TicketList
							viewer="customer"
							tickets={props.loaderData.tickets}
							emptyMessage="You haven't opened any tickets yet."
							getHref={(ticketNumber) => $path("/support/:ticketNumber", { ticketNumber })}
						/>
					</div>
					<Form method="POST" className="panel" aria-labelledby="new-ticket-title">
						<h3 id="new-ticket-title">Open a ticket</h3>
						<label htmlFor="ticket-subject">Subject</label>
						<input
							required
							name="subject"
							id="ticket-subject"
							maxLength={ticketSubjectMaxLength}
							placeholder="A short summary of your question"
						/>
						<label htmlFor="ticket-body">Message</label>
						<textarea
							required
							rows={6}
							name="body"
							id="ticket-body"
							maxLength={ticketBodyMaxLength}
							placeholder="Billing, bugs or a plugin idea"
						/>
						<FormError error={actionData?.error} />
						<button type="submit" disabled={isSubmitting} className="btn btn-primary">
							{isSubmitting ? "Sending…" : "Send ticket"}
						</button>
					</Form>
				</div>
			</div>
		</section>
	);
}
