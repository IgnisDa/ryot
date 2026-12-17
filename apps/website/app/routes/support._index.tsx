import { Effect } from "effect";
import { Form, useActionData, useNavigation } from "react-router";
import { $path } from "safe-routes";

import {
	ticketBodyMaxLength,
	ticketProductLabels,
	ticketSubjectMaxLength,
} from "~/features/support/limits";
import { TicketList } from "~/features/support/TicketList";
import { FormError } from "~/features/support/TicketMeta";
import {
	defaultTicketProduct,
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
			return { tickets, email: account.email, product: yield* defaultTicketProduct(account.id) };
		}),
	);

export const action = ({ request }: Route.ActionArgs) =>
	runPromise(recoverTicketInput(openTicket(request)));

export default function Page(props: Route.ComponentProps) {
	const navigation = useNavigation();
	const actionData = useActionData<typeof action>();
	const isSubmitting = navigation.state !== "idle";

	return (
		<section className="page support-page">
			<div className="wrap">
				<div className="page-head">
					<h1 className="page-title">Support</h1>
					<p className="lede">
						We’ll send reply notifications to <b>{props.loaderData.email}</b>.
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
						<label htmlFor="ticket-product">Product</label>
						<select
							required
							name="productType"
							id="ticket-product"
							defaultValue={props.loaderData.product}
						>
							{Object.entries(ticketProductLabels).map(([value, label]) => (
								<option key={value} value={value}>
									{label}
								</option>
							))}
						</select>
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
						<p>
							We delete closed tickets after 90 days. Deleting your Cloud account also removes its
							support tickets.
						</p>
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
