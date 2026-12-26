import { CurrentUser } from "@ryot-io/contract/auth-middleware";
import { RyotHttpApi } from "@ryot-io/contract/contract";
import { dieOnDbError } from "@ryot-io/contract/errors";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { makeCalendarSourcesService } from "./service";

export const CalendarSourcesRoutesLive = HttpApiBuilder.group(
	RyotHttpApi,
	"calendarSources",
	(handlers) =>
		Effect.map(makeCalendarSourcesService, (calendar) =>
			handlers.handle("setVisibility", ({ payload }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					return yield* calendar.setVisibility(user, payload).pipe(dieOnDbError);
				}),
			),
		),
);
