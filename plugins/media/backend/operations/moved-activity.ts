import { updateEventChange } from "@ryot-io/plugin-backend-sdk/core";

import type { MovedActivity } from "../../shared/media-activity-operations";

type Placement = { readonly occurredAt: string; readonly calendarDate?: null | string | undefined };

/** Moves `activity` to `at`; a backlog entry keeps no day of its own. */
export const placeActivity = (activity: MovedActivity, at: Placement) => {
	const { occurredAt, calendarDate } = at;
	if (activity.kind === "backlog") {
		return updateEventChange(activity.id, { occurredAt });
	}
	return updateEventChange(activity.id, {
		occurredAt,
		properties:
			calendarDate === null || calendarDate === undefined
				? { set: {}, remove: ["calendarDate"] }
				: { remove: [], set: { calendarDate } },
	});
};

export const restoreActivity = (activity: MovedActivity) => placeActivity(activity, activity);
