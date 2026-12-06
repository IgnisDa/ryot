import { cn } from "@ryot/ts-utils";
import { Form, Link } from "react-router";
import { $path } from "safe-routes";
import { withQuery } from "ufo";
import { z } from "zod";
import { requireAdmin } from "~/lib/admin.server";
import { TicketList } from "~/lib/components/support/TicketList";
import { Button } from "~/lib/components/ui/button";
import { listTickets } from "~/lib/tickets.server";
import type { Route } from "./+types/admin.tickets._index";

const filters = [
	{ value: "open", label: "Open" },
	{ value: "closed", label: "Closed" },
	{ value: "all", label: "All" },
] as const;

const filterSchema = z.enum(["open", "closed", "all"]).catch("open");

export const meta = () => [
	{ title: "Support tickets | Ryot Admin" },
	{ name: "robots", content: "noindex" },
];

export const loader = async ({ request }: Route.LoaderArgs) => {
	await requireAdmin(request);
	const url = new URL(request.url);
	const filter = filterSchema.parse(url.searchParams.get("filter"));
	const tickets = await listTickets({ filter });
	return { filter, tickets };
};

export default function Page(props: Route.ComponentProps) {
	return (
		<div className="mx-auto w-full max-w-4xl space-y-6 px-4 py-10 sm:px-6">
			<div className="flex flex-wrap items-center justify-between gap-4">
				<h1 className="text-3xl font-bold text-foreground">Support tickets</h1>
				<Form
					method="POST"
					action={withQuery($path("/admin"), { index: "", intent: "logout" })}
				>
					<Button variant="outline" size="sm" type="submit">
						Sign out
					</Button>
				</Form>
			</div>
			<div className="flex gap-2">
				{filters.map((filter) => (
					<Link
						key={filter.value}
						to={withQuery(".", { filter: filter.value })}
						className={cn(
							"rounded-md border px-3 py-1.5 text-sm transition-colors",
							props.loaderData.filter === filter.value
								? "border-primary bg-primary text-primary-foreground"
								: "border-border text-muted-foreground hover:text-foreground",
						)}
					>
						{filter.label}
					</Link>
				))}
			</div>
			<TicketList
				viewer="support"
				tickets={props.loaderData.tickets}
				emptyMessage="No tickets match this filter."
				getHref={(ticketNumber) =>
					$path("/admin/tickets/:ticketNumber", {
						ticketNumber: String(ticketNumber),
					})
				}
			/>
		</div>
	);
}
