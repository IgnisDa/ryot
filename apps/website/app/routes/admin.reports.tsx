import { Effect } from "effect";
import { Form, Link } from "react-router";
import { $path } from "safe-routes";

import { pendingReports, reviewReport } from "~/features/reports.server";
import { requireAdmin } from "~/features/support/admin-session.server";
import { FormattedDate } from "~/features/support/TicketMeta";
import { fromPromise } from "~/server/effect.server";
import { runPromise } from "~/server/runtime.server";

import type { Route } from "./+types/admin.reports";

const labels: Record<string, string> = {
	abuse: "Abuse",
	danger: "Danger",
	sexual: "Sexual content",
};
export const headers = () => ({ "Cache-Control": "private, no-store" });
export const loader = ({ request }: Route.LoaderArgs) =>
	runPromise(requireAdmin(request, $path("/admin/reports")).pipe(Effect.andThen(pendingReports)));
export const action = ({ request }: Route.ActionArgs) =>
	runPromise(
		Effect.gen(function* () {
			yield* requireAdmin(request, $path("/admin/reports"));
			yield* reviewReport(yield* fromPromise(() => request.formData()));
			return null;
		}),
	);
export default function Reports({ loaderData }: Route.ComponentProps) {
	return (
		<section className="page">
			<div className="wrap report-queue">
				<div className="page-head">
					<Link to={$path("/admin/tickets")}>Support tickets</Link>
					<h1 className="page-title">Ryo reports</h1>
					<p className="lede">
						For harmful responses, add a sanitized regression case and update the safeguard before
						marking it addressed.
					</p>
				</div>
				<div className="thread">
					{loaderData.length === 0 ? <p>No reports awaiting review.</p> : null}
					{loaderData.map((row) => (
						<article key={row.id} className="msg">
							<header>
								<b>{labels[row.reason] ?? "Other"}</b>
								<FormattedDate value={row.created} />
							</header>
							{row.explanation ? <p>{row.explanation}</p> : null}
							{row.excerpt ? (
								<p>
									<b>Excerpt</b>
									<br />
									{row.excerpt}
								</p>
							) : null}
							<Form method="post" className="report-actions">
								<input name="id" type="hidden" value={row.id} />
								<button name="outcome" value="safeguard" className="btn btn-primary">
									Safeguard updated
								</button>
								<button name="outcome" value="dismissed" className="btn btn-secondary">
									Dismiss
								</button>
							</Form>
						</article>
					))}
				</div>
			</div>
		</section>
	);
}
