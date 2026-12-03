import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { executeRyotqlRecipe } from "@ryot-app/plugin-backend-sdk/ryotql";

import {
	MediaMonitoringEnableInput,
	MediaMonitoringOutput,
} from "../../shared/media-monitoring-operations";
import { userMediaLibraryRecipe } from "../../shared/user-media-library";
import { libraryLinkUpsert } from "../lib/library-links";
import {
	alignedMediaMonitoringResults,
	queryMediaMonitoringTargets,
} from "./media-monitoring-shared";

export default defineOperation({
	output: MediaMonitoringOutput,
	name: "Enable media monitoring",
	slug: "media-monitoring-enable",
	input: MediaMonitoringEnableInput,
	public: {
		auth: "user",
		demoAccess: "protected",
		title: "Monitor titles",
		hints: { readOnly: false, idempotent: true, destructive: false },
		description:
			"Add provider-backed titles to the media library and enable monitoring. Existing membership and monitoring are preserved.",
	},
	run: (input, host) =>
		Effect.gen(function* () {
			const [targets, mediaLibrary] = yield* Effect.all([
				queryMediaMonitoringTargets(input.entityIds, host.executeRyotql),
				executeRyotqlRecipe(host.executeRyotql, userMediaLibraryRecipe({ kind: "self" }), {}),
			]);
			const output = {
				results: alignedMediaMonitoringResults(input.entityIds, targets, () => true),
			};
			if (targets.length === 0) {
				return { output };
			}
			return {
				output,
				changes: {
					relationships: {
						upserts: targets.flatMap(({ entityId }) =>
							(["in-media-library", "media-monitoring"] as const).map((slug) =>
								libraryLinkUpsert(slug, entityId, mediaLibrary.entityId),
							),
						),
					},
				},
			};
		}),
});
