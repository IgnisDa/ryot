import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import {
	CalendarSourceNotFound,
	type SetCalendarSourceVisibilityBody,
} from "@ryot-io/contract/modules/calendar-sources/schemas";
import { Effect } from "effect";

import { mapDatabaseErrors } from "#platform/db/errors";
import { DatabaseSession } from "#platform/db/session";

import { CalendarSourcesRepository } from "./repository";

export const makeCalendarSourcesService = Effect.gen(function* () {
	const repository = yield* CalendarSourcesRepository.make;
	const session = yield* DatabaseSession;
	const setVisibility = Effect.fn("CalendarSourcesService.setVisibility")(function* (
		user: Pick<CurrentUserValue, "id">,
		payload: SetCalendarSourceVisibilityBody,
	) {
		yield* mapDatabaseErrors(
			session.transaction(
				Effect.gen(function* () {
					yield* session.acquireUserWriteLock(user.id);
					const source = yield* repository.findEffective(user.id, payload.pluginId, payload.slug);
					if (!source) {
						return yield* new CalendarSourceNotFound({
							reason: { code: "calendar-source-not-found" },
						});
					}
					return yield* repository.setHidden(
						{ userId: user.id, slug: source.slug, pluginId: source.pluginId },
						payload.isHidden,
					);
				}),
			),
		);
		return payload;
	});
	return { setVisibility };
});
