import {
	createEventChange,
	deleteEventChange,
	executeRyotqlRecipe,
	executionStartedAt,
	existingEntity,
	updateEventChange,
} from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { entityEventScopeRevisionRecipe, readAllPages } from "@ryot-io/plugin-kit/ryotql";
import { EventId } from "@ryot-io/plugin-kit/schema";

import { shortVideosSetContract } from "../../shared/operation-contracts";
import { shortVideoRecordsRecipe } from "../../shared/short-video-recipes";
import { shortVideosEventSchemaSlug } from "../../shared/short-videos";
import { userMediaLibraryRecipe } from "../../shared/user-media-library";

export default defineOperation({
	name: "Set short videos watched",
	contract: shortVideosSetContract,
	public: {
		demoAccess: "protected",
		title: "Log short videos",
		hints: { idempotent: true, destructive: true },
		description:
			"Set how many short videos, such as YouTube Shorts, TikToks or Instagram Reels, were watched in one app on one day. The count replaces what was recorded for that app and day; zero removes it. To add to a day, read its count first.",
	},
	run: ({ app, date, count }, host, execution) =>
		Effect.gen(function* () {
			const { entityId } = yield* executeRyotqlRecipe(
				host.executeRyotql,
				userMediaLibraryRecipe({ kind: "self" }),
				{},
			);
			const revision = yield* executeRyotqlRecipe(
				host.executeRyotql,
				entityEventScopeRevisionRecipe({ kind: "self" }),
				{ entityId },
			);
			const { items } = yield* readAllPages((after) =>
				executeRyotqlRecipe(
					host.executeRyotql,
					shortVideoRecordsRecipe({ kind: "self" }),
					{ app, date },
					{ pages: { records: { after } } },
				),
			);
			const ids = items.map(({ id }) => EventId.make(id));
			const kept = count === 0 ? undefined : ids[0];
			const startedAt = yield* executionStartedAt(execution);
			const noon = `${date}T12:00:00.000Z`;
			return {
				output: { count },
				changes: {
					events: {
						baselines: [{ entityId, revision }],
						changes: [
							...ids.filter((id) => id !== kept).map((id) => deleteEventChange(id)),
							...(kept === undefined
								? []
								: [updateEventChange(kept, { properties: { remove: [], set: { count } } })]),
							...(count === 0 || kept !== undefined
								? []
								: [
										createEventChange("short-videos", {
											entity: existingEntity(entityId),
											eventSchemaSlug: shortVideosEventSchemaSlug,
											properties: { app, count, calendarDate: date },
											occurredAt: noon < startedAt ? noon : startedAt,
										}),
									]),
						],
					},
				},
			};
		}),
});
