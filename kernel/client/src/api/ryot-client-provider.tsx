import { RyotProvider } from "@ryot-io/plugin-client-sdk/react";
import { type ReactNode, useEffect, useSyncExternalStore } from "react";

import type { ClientLogin } from "#/api/login";
import { UsageContext } from "#/modules/analytics/usage";
import { BackgroundSubmissionsContext } from "#/modules/background-submissions/tray";

export function KernelRyotProvider({
	login,
	children,
}: {
	readonly login: ClientLogin;
	readonly children: ReactNode;
}) {
	const current = useSyncExternalStore(login.subscribe, login.isCurrent, login.isCurrent);
	useEffect(() => login.mount(), [login]);
	if (!current) {
		return null;
	}
	return (
		<RyotProvider runtime={login.ryotRuntime} hostServices={login.providerServices}>
			<UsageContext value={login.usage}>
				<BackgroundSubmissionsContext value={login.tray}>{children}</BackgroundSubmissionsContext>
			</UsageContext>
		</RyotProvider>
	);
}
