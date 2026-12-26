import { type EventChange, updateEventChange } from "@ryot-io/plugin-backend-sdk/core";

import type { MovedActivity } from "../../shared/media-activity-operations";

export type Placement = Pick<MovedActivity, "occurredAt" | "calendarDate">;
type Expected = Parameters<typeof updateEventChange>[2];

/** Moves `activity` to `at`, in time only when it keeps no day of its own. */
export const placeActivity = (
	activity: MovedActivity,
	at: Placement,
	expected?: Expected,
): EventChange => {
	const { occurredAt, calendarDate = null } = at;
	if (activity.calendarDate === undefined) {
		return updateEventChange(activity.id, { occurredAt }, expected);
	}
	return updateEventChange(
		activity.id,
		{
			occurredAt,
			properties:
				calendarDate === null
					? { set: {}, remove: ["calendarDate"] }
					: { remove: [], set: { calendarDate } },
		},
		expected,
	);
};
