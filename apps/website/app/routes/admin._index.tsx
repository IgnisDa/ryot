import { getActionIntent } from "@ryot/ts-utils";
import { ShieldCheck } from "lucide-react";
import { data, Form, redirect, useActionData } from "react-router";
import { $path } from "safe-routes";
import { match } from "ts-pattern";
import { withQuery } from "ufo";
import {
	clearAdminSessionCookie,
	createAdminSessionCookie,
	isAdminRequest,
	isValidAdminToken,
} from "~/lib/admin.server";
import { FormError } from "~/lib/components/support/shared";
import { Button } from "~/lib/components/ui/button";
import { Card } from "~/lib/components/ui/card";
import { Input } from "~/lib/components/ui/input";
import { getSafeRedirectPath } from "~/lib/general";
import type { Route } from "./+types/admin._index";

const getRedirectTo = (value: unknown) =>
	getSafeRedirectPath(value, "/admin/") ?? $path("/admin/tickets");

export const meta = () => [
	{ title: "Admin | Ryot" },
	{ name: "robots", content: "noindex" },
];

export const loader = async ({ request }: Route.LoaderArgs) => {
	const url = new URL(request.url);
	const redirectTo = getRedirectTo(url.searchParams.get("redirectTo"));
	if (await isAdminRequest(request)) throw redirect(redirectTo);
	return { redirectTo };
};

export const action = async ({ request }: Route.ActionArgs) => {
	const intent = getActionIntent(request);
	return await match(intent)
		.with("login", async () => {
			const formData = await request.formData();
			const token = formData.get("token")?.toString() ?? "";
			if (!isValidAdminToken(token))
				return data({ error: "Invalid admin access token." }, { status: 401 });
			return redirect(getRedirectTo(formData.get("redirectTo")), {
				headers: { "set-cookie": await createAdminSessionCookie() },
			});
		})
		.with("logout", async () =>
			redirect($path("/admin"), {
				headers: { "set-cookie": await clearAdminSessionCookie() },
			}),
		)
		.run();
};

export default function Page(props: Route.ComponentProps) {
	const actionData = useActionData<typeof action>();

	return (
		<div className="mx-auto flex w-full max-w-md flex-col px-4 py-24">
			<Card className="space-y-4 p-6">
				<div className="flex items-center gap-3">
					<ShieldCheck className="h-6 w-6 text-primary" />
					<h1 className="text-xl font-semibold text-foreground">
						Admin access
					</h1>
				</div>
				<p className="text-sm text-muted-foreground">
					Enter the server admin access token to manage support tickets.
				</p>
				<Form
					method="POST"
					className="space-y-4"
					action={withQuery(".?index", { intent: "login" })}
				>
					<input
						type="hidden"
						name="redirectTo"
						value={props.loaderData.redirectTo}
					/>
					<Input
						required
						name="token"
						type="password"
						autoComplete="off"
						placeholder="Admin access token"
					/>
					<FormError error={actionData?.error} />
					<Button type="submit" className="w-full">
						Continue
					</Button>
				</Form>
			</Card>
		</div>
	);
}
