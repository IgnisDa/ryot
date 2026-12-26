import { Effect } from "effect";
import { Form, Link } from "react-router";
import { $path } from "safe-routes";
import { withQuery } from "ufo";
import { z } from "zod";

import { requireAdmin } from "~/features/support/admin-session.server";
import { TicketList } from "~/features/support/TicketList";
import { listTickets } from "~/features/support/tickets.server";
import { runPromise } from "~/server/runtime.server";

import type { Route } from "./+types/admin.tickets._index";

const filters = [
	{ value: "open", label: "Open" },
	{ value: "closed", label: "Closed" },
	{ value: "all", label: "All" },
] as const;

const filterSchema = z.enum(["open", "closed", "all"]).catch("open");

export const meta = () => [
	{ title: "Support tickets | Ryot admin" },
	{ name: "robots", content: "noindex" },
];

export const loader = ({ request }: Route.LoaderArgs) =>
	runPromise(
		Effect.gen(function* () {
			yield* requireAdmin(request, $path("/admin/tickets"));
			const filter = filterSchema.parse(new URL(request.url).searchParams.get("filter"));
			const tickets = yield* listTickets({ filter });
			return { filter, tickets };
		}),
	);

export default function Page(props: Route.ComponentProps) {
	return (
		<section className="page">
			<div className="wrap">
				<div className="page-head">
					<h1 className="page-title">Support tickets</h1>
					<p className="lede">Tickets that need a reply from you come first.</p>
				</div>
				<div className="toolbar">
					<Link to={$path("/admin/reports")}>Ryo reports</Link>
					<nav className="seg" aria-label="Filter tickets">
						{filters.map((filter) => (
							<Link
								key={filter.value}
								to={withQuery(".", { filter: filter.value })}
								aria-current={props.loaderData.filter === filter.value ? "true" : undefined}
							>
								{filter.label}
							</Link>
						))}
					</nav>
					<Form method="POST" action={withQuery($path("/admin"), { index: "", intent: "logout" })}>
						<button type="submit" className="btn btn-secondary">
							Sign out
						</button>
					</Form>
				</div>
				<TicketList
					viewer="support"
					tickets={props.loaderData.tickets}
					emptyMessage="No tickets match this filter."
					getHref={(ticketNumber) => $path("/admin/tickets/:ticketNumber", { ticketNumber })}
				/>
			</div>
		</section>
	);
}
