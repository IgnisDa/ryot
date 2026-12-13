import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { createFileRoute } from "@tanstack/react-router";

import { arrangementQuery } from "#/modules/applications/service";
import { AuthService } from "#/modules/auth/service";
import { useIsDemoSession } from "#/modules/demo-protection";
import { AppScreen } from "#/modules/shell/app-screen";
import { BuiltinFieldsEditor } from "#/modules/trackers/builtin-fields";
import { TrackerMissing } from "#/modules/trackers/screens";

export const Route = createFileRoute("/_authenticated/tracker-fields")({
	component: TrackerFieldsRoute,
	validateSearch: (search): { readonly key: string } => ({
		key: typeof search.key === "string" ? search.key : "",
	}),
});

function TrackerFieldsRoute() {
	const t = useT();
	const { key } = Route.useSearch();
	const arrangement = useRyotQuery(arrangementQuery);
	const { server, runtime } = Route.useRouteContext();
	const readOnly = useIsDemoSession(runtime.runSync(AuthService).session(server));
	const destination = arrangement.data?.catalog.find((candidate) => candidate.key === key);
	const missing = arrangement.data !== undefined && destination === undefined;
	return (
		<AppScreen
			width="readable"
			backFallbackHref={destination?.href ?? "/trackers"}
			title={
				destination === undefined
					? t(kernelMessage("client.tracker-fields.title"))
					: formatDisplayText(t, destination.name)
			}
		>
			{missing ? (
				<TrackerMissing />
			) : (
				<BuiltinFieldsEditor key={key} trackerKey={key} readOnly={readOnly} />
			)}
		</AppScreen>
	);
}
