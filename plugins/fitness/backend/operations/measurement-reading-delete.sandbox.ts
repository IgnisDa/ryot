import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { EntityId } from "@ryot-app/plugin-kit/schema";

import {
	MeasurementReadingDeleteInput,
	MeasurementReadingOutput,
} from "../../shared/measurement-reading-operations";
import { requireMeasurementEntry } from "./measurement-readings";

export default defineOperation({
	output: MeasurementReadingOutput,
	slug: "measurement-reading-delete",
	name: "Delete measurement readings",
	input: MeasurementReadingDeleteInput,
	public: {
		auth: "user",
		demoAccess: "protected",
		title: "Delete measurement",
		hints: { readOnly: false, destructive: true, idempotent: false },
		description:
			"Permanently delete an existing measurement entry and its readings. Returns the deleted entry count.",
	},
	run: (input, host) =>
		Effect.gen(function* () {
			const entry = yield* requireMeasurementEntry(input.entryId, host.executeRyotql);
			return {
				output: { count: entry.readingCount },
				changes: {
					entities: {
						deletes: [{ entityId: EntityId.make(entry.id), entitySchemaSlug: "measurement-entry" }],
					},
				},
			};
		}),
});
