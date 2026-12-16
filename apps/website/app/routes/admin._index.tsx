import { Effect } from "effect";
import { data, Form, redirect, useActionData } from "react-router";
import { match } from "ts-pattern";
import { withQuery } from "ufo";

import {
	endAdminSession,
	getAdminRedirectPath,
	isAdminRequest,
	isValidAdminToken,
	startAdminSession,
} from "~/features/support/admin-session.server";
import { FormError } from "~/features/support/TicketMeta";
import { fromPromise } from "~/server/effect.server";
import { getActionIntent } from "~/server/forms.server";
import { runPromise } from "~/server/runtime.server";

import type { Route } from "./+types/admin._index";

export const meta = () => [{ title: "Admin | Ryot" }, { name: "robots", content: "noindex" }];

export const loader = ({ request }: Route.LoaderArgs) =>
	runPromise(
		Effect.gen(function* () {
			const redirectTo = getAdminRedirectPath(new URL(request.url).searchParams.get("redirectTo"));
			if (yield* isAdminRequest(request)) {
				return yield* Effect.fail(redirect(redirectTo));
			}
			return { redirectTo };
		}),
	);

export const action = ({ request }: Route.ActionArgs) =>
	runPromise(
		match(getActionIntent(request))
			.with("login", () =>
				Effect.gen(function* () {
					const form = yield* fromPromise(() => request.formData());
					const token = form.get("token");
					if (typeof token !== "string" || !isValidAdminToken(token)) {
						return data({ error: "Invalid admin access token." }, { status: 401 });
					}
					return yield* startAdminSession(getAdminRedirectPath(form.get("redirectTo")));
				}),
			)
			.with("logout", () => endAdminSession)
			.otherwise(() => Effect.succeed(new Response(null, { status: 400 }))),
	);

export default function Page(props: Route.ComponentProps) {
	const actionData = useActionData<typeof action>();

	return (
		<section className="page">
			<div className="wrap split">
				<div className="page-head">
					<h1 className="page-title">Admin access</h1>
					<p className="lede">Paste the server admin access token to manage support tickets.</p>
				</div>
				<Form method="POST" className="panel" action={withQuery(".?index", { intent: "login" })}>
					<input type="hidden" name="redirectTo" value={props.loaderData.redirectTo} />
					<label htmlFor="admin-token">Admin access token</label>
					<input required name="token" type="password" id="admin-token" autoComplete="off" />
					<FormError error={actionData && "error" in actionData ? actionData.error : undefined} />
					<button type="submit" className="btn btn-primary">
						Continue
					</button>
				</Form>
			</div>
		</section>
	);
}
