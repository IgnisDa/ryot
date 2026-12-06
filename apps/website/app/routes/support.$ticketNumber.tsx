import { useActionData } from "react-router";
import { $path } from "safe-routes";
import { TicketConversation } from "~/lib/components/support/TicketConversation";
import {
	getTicketThread,
	handleTicketThreadAction,
	parseTicketNumber,
	requireCustomer,
	TICKET_BODY_MAX_LENGTH,
} from "~/lib/tickets.server";
import type { Route } from "./+types/support.$ticketNumber";

const getCustomerThread = async (request: Request, ticketNumber: string) => {
	const customer = await requireCustomer(request);
	return await getTicketThread({
		customerId: customer.id,
		ticketNumber: parseTicketNumber(ticketNumber),
	});
};

export const meta = (props: Route.MetaArgs) => [
	{ title: `Ticket #${props.params.ticketNumber} | Ryot` },
];

export const loader = async ({ request, params }: Route.LoaderArgs) => {
	const thread = await getCustomerThread(request, params.ticketNumber);
	return { ...thread, bodyMaxLength: TICKET_BODY_MAX_LENGTH };
};

export const action = async ({ request, params }: Route.ActionArgs) => {
	const { ticket } = await getCustomerThread(request, params.ticketNumber);
	return await handleTicketThreadAction({
		ticket,
		request,
		author: "customer",
	});
};

export default function Page(props: Route.ComponentProps) {
	const actionData = useActionData<typeof action>();

	return (
		<TicketConversation
			viewer="customer"
			error={actionData?.error}
			backLabel="All tickets"
			backHref={$path("/support")}
			ticket={props.loaderData.ticket}
			messages={props.loaderData.messages}
			bodyMaxLength={props.loaderData.bodyMaxLength}
		/>
	);
}
