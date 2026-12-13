import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { buttonClassName } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createFileRoute, Link } from "@tanstack/react-router";

import { AppScreen } from "#/modules/shell/app-screen";
import { TrackerRecords } from "#/modules/trackers/records";
import { TrackerMissing } from "#/modules/trackers/screens";
import { trackersQuery } from "#/modules/trackers/service";

export const Route = createFileRoute("/_authenticated/trackers/$trackerId/")({
	component: TrackerRoute,
});

function TrackerRoute() {
	const t = useT();
	const { trackerId } = Route.useParams();
	const query = useRyotQuery(trackersQuery);
	const tracker = query.data?.find(({ id }) => id === trackerId);
	if (query.data !== undefined && tracker === undefined) {
		return (
			<AppScreen
				width="readable"
				backFallbackHref="/trackers"
				title={t(kernelMessage("client.trackers.title"))}
			>
				<TrackerMissing />
			</AppScreen>
		);
	}
	return (
		<AppScreen
			backFallbackHref="/trackers"
			title={
				tracker === undefined
					? t(kernelMessage("client.trackers.fallback-title"))
					: formatDisplayText(t, tracker.name)
			}
			actions={
				<Link
					params={{ trackerId }}
					to="/trackers/$trackerId/edit"
					className={buttonClassName("secondary", "md")}
				>
					<AppIcon name="pencil" />
					{t(kernelMessage("client.trackers.edit"))}
				</Link>
			}
		>
			<TrackerRecords trackerId={trackerId} />
		</AppScreen>
	);
}
