import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { buttonClassName } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createFileRoute, Link } from "@tanstack/react-router";

import { AuthService } from "#/modules/auth/service";
import { useIsDemoSession } from "#/modules/demo-protection";
import { AppScreen } from "#/modules/shell/app-screen";
import { TrackerList } from "#/modules/trackers/tracker-list";

export const Route = createFileRoute("/_authenticated/trackers/")({ component: TrackersRoute });

function TrackersRoute() {
	const t = useT();
	const { server, runtime } = Route.useRouteContext();
	const readOnly = useIsDemoSession(runtime.runSync(AuthService).session(server));
	const label = t(kernelMessage("client.trackers.new"));
	return (
		<AppScreen
			width="readable"
			title={t(kernelMessage("client.trackers.title"))}
			actions={
				<Link to="/trackers/new" className={buttonClassName("primary", "md")}>
					<AppIcon name="plus" />
					{label}
				</Link>
			}
			barActions={
				<Link to="/trackers/new" className={buttonClassName("ghost", "sm")}>
					<AppIcon name="plus" />
					{label}
				</Link>
			}
		>
			<TrackerList readOnly={readOnly} />
		</AppScreen>
	);
}
