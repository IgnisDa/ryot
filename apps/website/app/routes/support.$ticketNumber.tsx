import { useActionData } from "react-router";
import { $path } from "safe-routes";

import { TicketConversation } from "~/features/support/TicketConversation";
import {
	loadTicketThread,
	recoverTicketInput,
	updateTicketThread,
} from "~/features/support/tickets.server";
import { runPromise } from "~/server/runtime.server";

import type { Route } from "./+types/support.$ticketNumber";

export const meta = (props: Route.MetaArgs) => [
	{ title: `Ticket #${props.params.ticketNumber} | Ryot` },
];

export const loader = ({ params, request }: Route.LoaderArgs) =>
	runPromise(loadTicketThread(request, params.ticketNumber, "customer"));

export const action = ({ params, request }: Route.ActionArgs) =>
	runPromise(recoverTicketInput(updateTicketThread(request, params.ticketNumber, "customer")));

export default function Page(props: Route.ComponentProps) {
	const actionData = useActionData<typeof action>();

	return (
		<TicketConversation
			viewer="customer"
			error={actionData?.error}
			backHref={$path("/support")}
			ticket={props.loaderData.ticket}
			messages={props.loaderData.messages}
		/>
	);
}
