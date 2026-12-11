import { defineQuery } from "@ryot-io/plugin-backend-sdk/query";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { mediaMonitoringStatusQuery } from "../../shared/media-monitoring-operations";
import {
	alignedMediaMonitoringResults,
	queryMediaMonitoringTargets,
} from "../operations/media-monitoring-shared";

export default defineQuery({
	name: "Media monitoring status",
	slug: "media-monitoring-status",
	title: "Read monitoring status",
	contract: mediaMonitoringStatusQuery,
	description:
		"Library membership and monitoring status for visible provider-backed titles, one row per requested title in request order.",
	run: (input, host) =>
		queryMediaMonitoringTargets(input.entityIds, host.executeRyotql).pipe(
			Effect.map((targets) => ({
				items: alignedMediaMonitoringResults(
					input.entityIds,
					targets,
					(target) => target.monitoringLibraryId !== null,
				),
			})),
		),
});
