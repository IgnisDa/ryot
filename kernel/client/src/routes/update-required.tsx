import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button } from "@ryot-io/plugin-ui-sdk";
import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { Effect } from "effect";

import { AuthService } from "#/modules/auth/service";
import { AuthStatus } from "#/modules/auth/status";
import { sanitizeRedirect } from "#/modules/server/redirect";
import { ServerService } from "#/modules/server/service";

export const Route = createFileRoute("/update-required")({
	component: UpdateRequired,
	validateSearch: (search) => ({ redirect: sanitizeRedirect(search.redirect) }),
	beforeLoad: ({ search, context }) =>
		context.runtime.runPromise(
			Effect.gen(function* () {
				const server = yield* Effect.flatMap(ServerService, (service) => service.selected);
				if (server === null) {
					throw redirect({ search, replace: true, to: "/onboarding" });
				}
				const compatibility = yield* Effect.flatMap(ServerService, (service) =>
					service.compatibility(server),
				);
				if (compatibility === undefined || compatibility.code === "compatible") {
					throw redirect({ replace: true, href: search.redirect ?? "/" });
				}
				return { server, compatibility };
			}),
		),
});

function UpdateRequired() {
	const t = useT();
	const router = useRouter();
	const search = Route.useSearch();
	const navigate = Route.useNavigate();
	const { server, runtime, compatibility } = Route.useRouteContext();

	function tryAgain() {
		runtime.runSync(Effect.flatMap(ServerService, (service) => service.forgetCompatibility));
		return router.invalidate();
	}

	function changeServer() {
		return runtime.runPromise(
			Effect.gen(function* () {
				yield* Effect.flatMap(AuthService, (auth) => auth.changeServer(server));
				yield* Effect.promise(() => navigate({ search, replace: true, to: "/onboarding" }));
			}),
		);
	}

	return (
		<AuthStatus
			title={t(
				compatibility.code === "client-update-required"
					? kernelMessage("client.route.update-required.app-title")
					: kernelMessage("client.route.update-required.server-title"),
			)}
			message={t(
				compatibility.code === "client-update-required"
					? kernelMessage("client.route.update-required.app-detail")
					: kernelMessage("client.route.update-required.server-detail", {
							release: compatibility.release,
						}),
			)}
			actions={
				<>
					<Button
						type="button"
						variant="primary"
						className="w-full"
						onClick={() => void tryAgain()}
					>
						{t(kernelMessage("common.action.try-again"))}
					</Button>
					<Button type="button" variant="ghost" onClick={() => void changeServer()}>
						{t(kernelMessage("client.route.auth.change-server"))}
					</Button>
				</>
			}
		/>
	);
}
