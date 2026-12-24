import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createFileRoute } from "@tanstack/react-router";

import { AuthService } from "#/modules/auth/service";
import { useIsDemoSession } from "#/modules/demo-protection";
import { HomeScreen } from "#/modules/home/home-screen";
import { HomeSectionsFrame } from "#/modules/pages/runtime/home-sections-frame";
import { usePluginCatalog } from "#/modules/plugins/catalog/provider";
import { AppScreen } from "#/modules/shell/app-screen";
import { useEdge } from "#/modules/shell/authenticated-shell-context";

export const Route = createFileRoute("/_authenticated/home")({ component: HomeRoute });

function HomeRoute() {
	const t = useT();
	const edge = useEdge();
	const { catalog } = usePluginCatalog();
	const { server, runtime } = Route.useRouteContext();
	const readOnly = useIsDemoSession(runtime.runSync(AuthService).session(server));
	return (
		<AppScreen width="full" title={t(kernelMessage("client.shell.home"))}>
			<HomeScreen
				catalog={catalog}
				readOnly={readOnly}
				compact={edge.compact}
				sections={<HomeSectionsFrame compact={edge.compact} />}
			/>
		</AppScreen>
	);
}
