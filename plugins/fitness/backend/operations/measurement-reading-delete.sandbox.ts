import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { EntityId } from "@ryot-io/plugin-kit/schema";

import { measurementReadingDeleteContract } from "../../shared/operation-contracts";
import { requireMeasurementEntry } from "./measurement-readings";

export default defineOperation({
	name: "Delete measurement readings",
	contract: measurementReadingDeleteContract,
	public: {
		auth: "user",
		demoAccess: "protected",
		title: "Delete measurement",
		hints: { destructive: true, idempotent: false },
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
