import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { buttonClassName } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createFileRoute, Link, useNavigate, useRouter } from "@tanstack/react-router";

import { historyEntry } from "#/modules/navigation/history-entry";
import { navigatePageSearch } from "#/modules/pages/runtime/page-search";
import { AppScreen } from "#/modules/shell/app-screen";
import { type TrackerFocus, TrackerRecords } from "#/modules/trackers/records";
import { TrackerMissing } from "#/modules/trackers/screens";
import { trackersQuery } from "#/modules/trackers/service";

const searchId = (value: unknown) =>
	typeof value === "string" && value !== "" ? value : undefined;

type TrackerSearch = {
	readonly log?: true | undefined;
	readonly item?: string | undefined;
	readonly entry?: string | undefined;
};

export const Route = createFileRoute("/_authenticated/trackers/$trackerId/")({
	component: TrackerRoute,
	validateSearch: (search): TrackerSearch => ({
		item: searchId(search.item),
		entry: searchId(search.entry),
		log: search.log === true || search.log === "true" ? true : undefined,
	}),
});

const trackerFocus = (search: TrackerSearch): undefined | TrackerFocus => {
	if (search.entry !== undefined) {
		return { kind: "entry", id: search.entry };
	}
	if (search.item !== undefined) {
		return { kind: "item", id: search.item };
	}
	return search.log === true ? { kind: "log" } : undefined;
};

function TrackerRoute() {
	const t = useT();
	const router = useRouter();
	const navigate = useNavigate();
	const { trackerId } = Route.useParams();
	const focus = trackerFocus(Route.useSearch());
	const clearFocus = () => {
		const { location } = router.state;
		navigatePageSearch(navigate, {
			location,
			replace: true,
			entryKey: historyEntry(location.state).key,
			update: { log: null, item: null, entry: null },
		});
	};
	const query = useRyotQuery(trackersQuery);
	const tracker = query.data?.find(({ id }) => id === trackerId);
	const edit = t(kernelMessage("client.trackers.edit"));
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
			title={
				tracker === undefined
					? t(kernelMessage("client.trackers.fallback-title"))
					: formatDisplayText(t, tracker.name)
			}
			barActions={
				<Link
					params={{ trackerId }}
					to="/trackers/$trackerId/edit"
					className={buttonClassName("ghost", "sm")}
				>
					<AppIcon name="pencil" />
					{edit}
				</Link>
			}
			actions={
				<Link
					params={{ trackerId }}
					to="/trackers/$trackerId/edit"
					className={buttonClassName("secondary", "md")}
				>
					<AppIcon name="pencil" />
					{edit}
				</Link>
			}
		>
			<TrackerRecords focus={focus} key={trackerId} trackerId={trackerId} onFocused={clearFocus} />
		</AppScreen>
	);
}
