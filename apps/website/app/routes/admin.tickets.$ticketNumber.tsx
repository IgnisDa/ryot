import { useActionData } from "react-router";
import { $path } from "safe-routes";
import { requireAdmin } from "~/lib/admin.server";
import { TicketConversation } from "~/lib/components/support/TicketConversation";
import {
	getTicketThread,
	handleTicketThreadAction,
	parseTicketNumber,
	TICKET_BODY_MAX_LENGTH,
} from "~/lib/tickets.server";
import type { Route } from "./+types/admin.tickets.$ticketNumber";

const getAdminThread = async (request: Request, ticketNumber: string) => {
	await requireAdmin(request);
	return await getTicketThread({
		ticketNumber: parseTicketNumber(ticketNumber),
	});
};

export const meta = (props: Route.MetaArgs) => [
	{ title: `Ticket #${props.params.ticketNumber} | Ryot Admin` },
	{ name: "robots", content: "noindex" },
];

export const loader = async ({ request, params }: Route.LoaderArgs) => {
	const thread = await getAdminThread(request, params.ticketNumber);
	return { ...thread, bodyMaxLength: TICKET_BODY_MAX_LENGTH };
};

export const action = async ({ request, params }: Route.ActionArgs) => {
	const { ticket } = await getAdminThread(request, params.ticketNumber);
	return await handleTicketThreadAction({ ticket, request, author: "support" });
};

export default function Page(props: Route.ComponentProps) {
	const actionData = useActionData<typeof action>();

	return (
		<TicketConversation
			viewer="support"
			backLabel="All tickets"
			error={actionData?.error}
			ticket={props.loaderData.ticket}
			backHref={$path("/admin/tickets")}
			messages={props.loaderData.messages}
			bodyMaxLength={props.loaderData.bodyMaxLength}
		/>
	);
}
