import { useActionData } from "react-router";
import { $path } from "safe-routes";

import { TicketConversation } from "~/features/support/TicketConversation";
import {
	loadTicketThread,
	recoverTicketInput,
	updateTicketThread,
} from "~/features/support/tickets.server";
import { runPromise } from "~/server/runtime.server";

import type { Route } from "./+types/admin.tickets.$ticketNumber";

export const meta = (props: Route.MetaArgs) => [
	{ title: `Ticket #${props.params.ticketNumber} | Ryot admin` },
	{ name: "robots", content: "noindex" },
];

export const loader = ({ params, request }: Route.LoaderArgs) =>
	runPromise(loadTicketThread(request, params.ticketNumber, "support"));

export const action = ({ params, request }: Route.ActionArgs) =>
	runPromise(recoverTicketInput(updateTicketThread(request, params.ticketNumber, "support")));

export default function Page(props: Route.ComponentProps) {
	const actionData = useActionData<typeof action>();

	return (
		<TicketConversation
			viewer="support"
			error={actionData?.error}
			ticket={props.loaderData.ticket}
			backHref={$path("/admin/tickets")}
			messages={props.loaderData.messages}
		/>
	);
}
