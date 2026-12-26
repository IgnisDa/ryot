import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { finishInstant, progressInstant, startInstant } from "../../shared/activity-day";
import type { MediaActivityWhen } from "../../shared/media-activity-operations";

export type ActivityDate = {
	readonly occurredAt: string;
	readonly properties: {
		readonly startedOn?: string;
		readonly dateUnknown?: true;
		readonly calendarDate?: string;
	};
};

/** The instant and date properties an event of `eventSchemaSlug` stores for `when`. */
export const resolveWhen = (
	host: Pick<ScriptHost, "getUserPreferences">,
	when: MediaActivityWhen,
	eventSchemaSlug: string,
	submittedAt: string,
): Effect.Effect<ActivityDate, unknown> =>
	Effect.gen(function* () {
		if (when.kind === "now") {
			return { properties: {}, occurredAt: submittedAt };
		}
		if (when.kind === "unknown") {
			return { occurredAt: submittedAt, properties: { dateUnknown: true } };
		}
		if (when.kind === "time") {
			return {
				occurredAt: when.finishedOn,
				properties: when.startedOn === undefined ? {} : { startedOn: when.startedOn },
			};
		}
		const { timeZone } = yield* host.getUserPreferences();
		const occurredAt =
			eventSchemaSlug === "progress"
				? progressInstant(when.finishedOn, submittedAt)
				: finishInstant(when.finishedOn, timeZone, submittedAt);
		return {
			occurredAt,
			properties: {
				calendarDate: when.finishedOn,
				...(when.startedOn === undefined
					? {}
					: { startedOn: startInstant(when.startedOn, timeZone, occurredAt) }),
			},
		};
	});
