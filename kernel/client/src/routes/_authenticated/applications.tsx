import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Skeleton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { createFileRoute } from "@tanstack/react-router";

import { readAppId } from "#/api/application-id";
import { ApplicationsManager } from "#/modules/applications/manager";
import { changeAppMutation, directoryQuery, launchHref } from "#/modules/applications/profiles";
import { arrangementQuery } from "#/modules/applications/service";
import { AuthService } from "#/modules/auth/service";
import { useIsDemoSession } from "#/modules/demo-protection";
import { libraryQuery } from "#/modules/questions/service";
import { AppScreen } from "#/modules/shell/app-screen";
import { HOME_HREF } from "#/modules/shell/destinations";

export const Route = createFileRoute("/_authenticated/applications")({
	component: ApplicationsRoute,
});

function ApplicationsRoute() {
	const t = useT();
	const { server, runtime } = Route.useRouteContext();
	const demo = useIsDemoSession(runtime.runSync(AuthService).session(server));
	const directory = useRyotQuery(directoryQuery);
	const arrangement = useRyotQuery(arrangementQuery);
	const library = useRyotQuery(libraryQuery);
	const change = useRyotMutation(changeAppMutation);
	let content = (
		<div
			role="status"
			className="grid gap-3"
			aria-label={t(kernelMessage("common.status.loading"))}
		>
			<Skeleton className="h-14 rounded-lg" />
			<Skeleton className="h-14 rounded-lg" />
		</div>
	);
	if (directory.data !== undefined) {
		content = (
			<ApplicationsManager
				demo={demo}
				hrefOf={launchHref}
				currentId={readAppId()}
				directory={directory.data}
				reload={directory.refetch}
				change={change.mutateEffect}
				questions={library.data?.saved ?? []}
				trackers={(arrangement.data?.catalog ?? []).filter(
					(destination) => destination.tracker !== undefined,
				)}
			/>
		);
	} else if (directory.isError) {
		content = (
			<StatusMessage
				tone="error"
				action={{ onClick: directory.refetch, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.apps.load-failed"))}
			</StatusMessage>
		);
	}
	return (
		<AppScreen
			width="readable"
			backFallbackHref={HOME_HREF}
			title={t(kernelMessage("client.apps.title"))}
		>
			{content}
		</AppScreen>
	);
}
