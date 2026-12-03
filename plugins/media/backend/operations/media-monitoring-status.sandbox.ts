import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import {
	MediaMonitoringOutput,
	MediaMonitoringStatusInput,
} from "../../shared/media-monitoring-operations";
import {
	alignedMediaMonitoringResults,
	queryMediaMonitoringTargets,
} from "./media-monitoring-shared";

export default defineOperation({
	output: MediaMonitoringOutput,
	name: "Media monitoring status",
	slug: "media-monitoring-status",
	input: MediaMonitoringStatusInput,
	public: {
		auth: "user",
		demoAccess: "allowed",
		title: "Read monitoring status",
		hints: { readOnly: true, idempotent: true, destructive: false },
		description:
			"Read library membership and monitoring status for visible provider-backed titles without changing user data.",
	},
	run: (input, host) =>
		queryMediaMonitoringTargets(input.entityIds, host.executeRyotql).pipe(
			Effect.map((targets) => ({
				results: alignedMediaMonitoringResults(
					input.entityIds,
					targets,
					(target) => target.monitoringLibraryId !== null,
				),
			})),
			Effect.map((output) => ({ output })),
		),
});
