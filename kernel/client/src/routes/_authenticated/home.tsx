import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createFileRoute } from "@tanstack/react-router";

import { AuthService } from "#/modules/auth/service";
import { useIsDemoSession } from "#/modules/demo-protection";
import { HomeShortcuts } from "#/modules/home/home-shortcuts";
import { AppScreen } from "#/modules/shell/app-screen";
import { useEdge } from "#/modules/shell/authenticated-shell-context";

export const Route = createFileRoute("/_authenticated/home")({ component: HomeRoute });

function HomeRoute() {
	const t = useT();
	const edge = useEdge();
	const { server, runtime } = Route.useRouteContext();
	const readOnly = useIsDemoSession(runtime.runSync(AuthService).session(server));
	return (
		<AppScreen width="readable" title={t(kernelMessage("client.shell.home"))}>
			<HomeShortcuts readOnly={readOnly} compact={edge.compact} />
		</AppScreen>
	);
}
