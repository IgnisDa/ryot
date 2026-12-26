import { useNavigate } from "@tanstack/react-router";
import { Effect } from "effect";

import { HostedAuthService } from "#/modules/auth/hosted-service";
import type { ClientRuntime } from "#/runtime";

export const useHostedManagementFinish = (
	runtime: ClientRuntime,
	from: undefined | "settings",
	showFinished: () => void,
) => {
	const navigate = useNavigate();
	return () =>
		runtime.runFork(
			runtime
				.runSync(HostedAuthService)
				.signOutHosted.pipe(
					Effect.ignore,
					Effect.andThen(
						from === "settings"
							? Effect.promise(() => navigate({ replace: true, to: "/settings/account" }))
							: Effect.sync(showFinished),
					),
				),
		);
};
