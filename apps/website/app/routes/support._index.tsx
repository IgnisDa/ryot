import { Form, redirect, useActionData, useNavigation } from "react-router";
import { $path } from "safe-routes";
import { FormError } from "~/lib/components/support/shared";
import { TicketList } from "~/lib/components/support/TicketList";
import { Button } from "~/lib/components/ui/button";
import { Card } from "~/lib/components/ui/card";
import { Input } from "~/lib/components/ui/input";
import { Textarea } from "~/lib/components/ui/textarea";
import {
	createTicket,
	listTickets,
	newTicketSchema,
	parseTicketForm,
	requireCustomer,
	runTicketAction,
	TICKET_BODY_MAX_LENGTH,
	TICKET_SUBJECT_MAX_LENGTH,
} from "~/lib/tickets.server";
import type { Route } from "./+types/support._index";

export const meta = () => [{ title: "Support | Ryot" }];

export const loader = async ({ request }: Route.LoaderArgs) => {
	const customer = await requireCustomer(request);
	const tickets = await listTickets({ customerId: customer.id });
	return {
		tickets,
		email: customer.email,
		bodyMaxLength: TICKET_BODY_MAX_LENGTH,
		subjectMaxLength: TICKET_SUBJECT_MAX_LENGTH,
	};
};

export const action = async ({ request }: Route.ActionArgs) => {
	const customer = await requireCustomer(request);
	return await runTicketAction(async () => {
		const formData = await request.formData();
		const input = parseTicketForm(formData, newTicketSchema);
		const ticket = await createTicket({ ...input, customer });
		const ticketNumber = String(ticket.ticketNumber);
		return redirect($path("/support/:ticketNumber", { ticketNumber }));
	});
};

export default function Page(props: Route.ComponentProps) {
	const navigation = useNavigation();
	const actionData = useActionData<typeof action>();

	const isSubmitting = navigation.state !== "idle";

	return (
		<div className="mx-auto w-full max-w-3xl space-y-10 px-4 py-10 sm:px-6">
			<div>
				<h1 className="text-3xl font-bold text-foreground">Support</h1>
				<p className="mt-2 text-muted-foreground">
					Signed in as {props.loaderData.email}. We'll email you whenever
					there's a reply, and you can respond here.
				</p>
			</div>
			<section className="space-y-3">
				<h2 className="text-lg font-semibold text-foreground">Your tickets</h2>
				<TicketList
					viewer="customer"
					tickets={props.loaderData.tickets}
					emptyMessage="You have not opened any tickets yet."
					getHref={(ticketNumber) =>
						$path("/support/:ticketNumber", {
							ticketNumber: String(ticketNumber),
						})
					}
				/>
			</section>
			<section className="space-y-3">
				<h2 className="text-lg font-semibold text-foreground">
					Open a new ticket
				</h2>
				<Card className="p-6">
					<Form method="POST" className="space-y-4">
						<div className="space-y-2">
							<label htmlFor="ticket-subject" className="text-sm font-medium">
								Subject
							</label>
							<Input
								required
								name="subject"
								id="ticket-subject"
								placeholder="A short summary of your question"
								maxLength={props.loaderData.subjectMaxLength}
							/>
						</div>
						<div className="space-y-2">
							<label htmlFor="ticket-body" className="text-sm font-medium">
								Message
							</label>
							<Textarea
								rows={6}
								required
								name="body"
								id="ticket-body"
								maxLength={props.loaderData.bodyMaxLength}
								placeholder="Tell us how we can help you..."
							/>
						</div>
						<FormError error={actionData?.error} />
						<Button type="submit" className="w-full" disabled={isSubmitting}>
							{isSubmitting ? "Submitting..." : "Submit ticket"}
						</Button>
					</Form>
				</Card>
			</section>
		</div>
	);
}
