import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { createFileRoute } from "@tanstack/react-router";

import { AuthService } from "#/modules/auth/service";
import { useIsDemoSession } from "#/modules/demo-protection";
import { AppScreen } from "#/modules/shell/app-screen";
import { TrackerEditor } from "#/modules/trackers/editor";
import {
	TrackerCatalogState,
	TrackerMissing,
	useLeaveTrackerEditor,
} from "#/modules/trackers/screens";
import { trackersQuery } from "#/modules/trackers/service";

export const Route = createFileRoute("/_authenticated/trackers/$trackerId/edit")({
	component: EditTrackerRoute,
});

function EditTrackerRoute() {
	const t = useT();
	const leave = useLeaveTrackerEditor();
	const { trackerId } = Route.useParams();
	const query = useRyotQuery(trackersQuery);
	const { server, runtime } = Route.useRouteContext();
	const readOnly = useIsDemoSession(runtime.runSync(AuthService).session(server));
	const tracker = query.data?.find(({ id }) => id === trackerId);
	let content = <TrackerCatalogState query={query} />;
	if (query.data !== undefined) {
		content =
			tracker === undefined ? (
				<TrackerMissing />
			) : (
				<TrackerEditor
					key={trackerId}
					latest={tracker}
					readOnly={readOnly}
					catalog={query.data}
					onSaved={leave.saved}
					onCancel={leave.cancel}
					onRefresh={query.refetch}
				/>
			);
	}
	return (
		<AppScreen
			width="readable"
			title={t(kernelMessage("client.trackers.edit.title"))}
			backFallbackHref={`/trackers/${encodeURIComponent(trackerId)}`}
		>
			{content}
		</AppScreen>
	);
}
