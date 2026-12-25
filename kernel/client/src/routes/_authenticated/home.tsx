import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";

import { AuthService } from "#/modules/auth/service";
import { useIsDemoSession } from "#/modules/demo-protection";
import { HomeScreen } from "#/modules/home/home-screen";
import { HomeLogButton } from "#/modules/home/log-button";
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
	const [addingShortcut, setAddingShortcut] = useState(false);
	const log = <HomeLogButton readOnly={readOnly} onAddShortcut={() => setAddingShortcut(true)} />;
	return (
		<AppScreen
			width="wide"
			actions={edge.compact ? undefined : log}
			barActions={edge.compact ? log : undefined}
			title={t(kernelMessage("client.shell.home"))}
		>
			<HomeScreen
				catalog={catalog}
				readOnly={readOnly}
				compact={edge.compact}
				addingShortcut={addingShortcut}
				onAddingShortcutChange={setAddingShortcut}
				sections={<HomeSectionsFrame compact={edge.compact} />}
			/>
		</AppScreen>
	);
}
