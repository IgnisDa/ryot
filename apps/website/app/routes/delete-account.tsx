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
	if (page.state === "pending") {
		return (
			<section role="status" className="page wrap deletion-page">
				<h1 className="page-title">Deletion requested</h1>
				<p className="lede">
					We received your request. We’ll email you when deletion finishes. You can close this page.
				</p>
			</section>
		);
	}
	return (
		<section className="page wrap deletion-page">
			<h1 className="page-title">Delete your Ryot account</h1>
			<div className="panel">
				<h2>Ryot Cloud</h2>
				<p>
					Access ends immediately. Your Cloud plan stops renewing, and we permanently delete your
					data, uploads and exports. There’s no recovery period. Your self-hosted purchases stay
					available.
				</p>
				<p>
					To keep a copy, download an export from <strong>Settings → Backups</strong> before
					continuing.
				</p>
				<p>
					We keep required tax and accounting records. We delete Cloud tickets and contact form
					messages. If you have a self-hosted purchase, you can still sign in and you keep your
					other tickets. Otherwise we delete all tickets. Copies in our own backups go when newer
					backups replace them. Refunds follow our <a href="/terms#refunds">refund policy</a>.
				</p>
				{page.state === "confirm" && (
					<Form method="post">
						<p>
							Delete the Cloud account linked to <strong>{page.email}</strong>?
						</p>
						<input name="proof" type="hidden" value={page.proof} />
						<button type="submit" name="confirm" value="delete" className="btn btn-danger">
							Permanently delete my Cloud account
						</button>
					</Form>
				)}
				{page.state === "invalid" && (
					<p role="alert">Confirmation expired. Reload this page and try again.</p>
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
			</div>
			<div>
				<h2>Self-hosted Ryot</h2>
				<p>
					On your server, open <strong>Settings → Account → Delete account</strong>. Your server
					administrator manages backups.
				</p>
			</div>
		</section>
	);
}
