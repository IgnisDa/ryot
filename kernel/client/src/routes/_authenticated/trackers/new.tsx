import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { createFileRoute } from "@tanstack/react-router";

import { AuthService } from "#/modules/auth/service";
import { useIsDemoSession } from "#/modules/demo-protection";
import { AppScreen } from "#/modules/shell/app-screen";
import { TrackerEditor } from "#/modules/trackers/editor";
import { TrackerCatalogState, useLeaveTrackerEditor } from "#/modules/trackers/screens";
import { trackersQuery } from "#/modules/trackers/service";

export const Route = createFileRoute("/_authenticated/trackers/new")({
	component: NewTrackerRoute,
});

function NewTrackerRoute() {
	const t = useT();
	const leave = useLeaveTrackerEditor();
	const query = useRyotQuery(trackersQuery);
	const { server, runtime } = Route.useRouteContext();
	const readOnly = useIsDemoSession(runtime.runSync(AuthService).session(server));
	return (
		<AppScreen
			width="readable"
			backFallbackHref="/trackers"
			title={t(kernelMessage("client.trackers.create.title"))}
		>
			{query.data === undefined && !query.isError ? (
				<TrackerCatalogState query={query} />
			) : (
				<TrackerEditor
					latest={null}
					readOnly={readOnly}
					onSaved={leave.saved}
					onCancel={leave.cancel}
					onRefresh={query.refetch}
					catalog={query.data ?? []}
				/>
			)}
		</AppScreen>
	);
}
