import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createFileRoute } from "@tanstack/react-router";

import { AuthService } from "#/modules/auth/service";
import { useIsDemoSession } from "#/modules/demo-protection";
import { RulesScreen } from "#/modules/rules/rules-screen";
import { AppScreen } from "#/modules/shell/app-screen";
import { QUESTIONS_HREF } from "#/modules/shell/destinations";

export const Route = createFileRoute("/_authenticated/rules")({ component: RulesRoute });

function RulesRoute() {
	const t = useT();
	const { server, runtime } = Route.useRouteContext();
	const demo = useIsDemoSession(runtime.runSync(AuthService).session(server));
	return (
		<AppScreen
			width="readable"
			backFallbackHref={QUESTIONS_HREF}
			title={t(kernelMessage("client.rules.title"))}
		>
			<RulesScreen demo={demo} />
		</AppScreen>
	);
}
