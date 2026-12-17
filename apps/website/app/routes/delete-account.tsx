import { Form } from "react-router";

import { deletionPage } from "~/features/account/deletion.server";
import { getLoginUrl } from "~/lib/general";
import { runPromise } from "~/server/runtime.server";

import type { Route } from "./+types/delete-account";

export const loader = ({ request }: Route.LoaderArgs) => runPromise(deletionPage(request));
export const action = ({ request }: Route.ActionArgs) => runPromise(deletionPage(request));
export const meta = () => [
	{ title: "Delete your account | Ryot" },
	{ name: "referrer", content: "no-referrer" },
];
export default function DeleteAccount({ loaderData, actionData }: Route.ComponentProps) {
	const page = actionData ?? loaderData;
	return (
		<section className="page">
			<div className="wrap split">
				<div className="page-head">
					<h1 className="page-title">Delete your Ryot account</h1>
					<p className="lede">
						On a self-hosted server, open Settings → Account → Delete account on that server. Its
						administrator manages backups.
					</p>
				</div>
				<div className="prose">
					<h2>Ryot Cloud</h2>
					{page.state === "pending" ? (
						<p role="status">
							We received your request. We’ll email you when deletion finishes. You can close this
							page.
						</p>
					) : (
						<>
							<p>
								Access ends immediately. We permanently delete your Cloud data, uploads and exports,
								and stop Cloud renewal. There’s no recovery period. Self-hosted purchases stay
								available. Refunds are separate and follow our{" "}
								<a href="/terms#refunds">refund policy</a>.
							</p>
							<p>
								We keep billing records required for tax and accounting. We keep shared support
								history if you have another purchase. Otherwise we erase your support conversations.
								Disaster recovery copies expire on the backup rotation.
							</p>
							<p>To keep a copy, download an export from Settings → Backups before continuing.</p>
							{page.state === "confirm" && (
								<Form method="post" className="prose">
									<p>
										Delete the Cloud account linked to <strong>{page.email}</strong>?
									</p>
									<input name="proof" type="hidden" value={page.proof} />
									<button type="submit" name="confirm" value="delete" className="btn btn-primary">
										Permanently delete my Cloud account
									</button>
								</Form>
							)}
							{page.state === "invalid" && (
								<p>Confirmation expired. Reload this page and try again.</p>
							)}
							{(page.state === "login" || page.state === "mismatch") && (
								<>
									{page.state === "mismatch" && (
										<p role="alert">
											No matching Cloud account was found. Check your sign-in or start again from
											Settings.
										</p>
									)}
									<a className="btn btn-primary" href={getLoginUrl(page.path)}>
										Sign in again to continue
									</a>
								</>
							)}
						</>
					)}
				</div>
			</div>
		</section>
	);
}
