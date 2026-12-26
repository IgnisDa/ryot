import { CalendarSourceNotFound } from "@ryot-io/contract/modules/calendar-sources/schemas";
import type { PreparedClientPage } from "@ryot-io/contract/modules/pages/schemas";
import { CALENDAR_KERNEL_RENDERER_DISPLAY_NAME } from "@ryot-io/contract/modules/saved-views/schemas";
import type {
	PluginCalendarSourceVisibilityOutcome,
	PluginCalendarSourceVisibilityRequest,
} from "@ryot-io/plugin-client-contract";
import { Effect } from "effect";

import {
	type AuthenticatedApi,
	AuthenticatedApiError,
	bindAuthenticatedGroup,
} from "#/api/authenticated";
import type { ApiScope } from "#/api/scope";

import { invalidRequest } from "./plugin-contributor";

// Limits the capability to the kernel calendar document; the server scopes the write to the user.
const isCalendarPage = (identity: PreparedClientPage["identity"]) =>
	identity.kind === "kernel-saved-view" &&
	identity.rendererName === CALENDAR_KERNEL_RENDERER_DISPLAY_NAME;

export const calendarSourceVisibilityOutcome = (
	api: AuthenticatedApi["Service"],
	scope: ApiScope,
	identity: PreparedClientPage["identity"],
	request: PluginCalendarSourceVisibilityRequest,
): Effect.Effect<PluginCalendarSourceVisibilityOutcome> =>
	isCalendarPage(identity)
		? bindAuthenticatedGroup(api, "calendarSources")(scope, (group) =>
				group.setVisibility({ payload: request }),
			).pipe(
				Effect.match({
					onSuccess: () => ({ outcome: "success" }) as const,
					onFailure: (error) =>
						error instanceof AuthenticatedApiError && error.cause instanceof CalendarSourceNotFound
							? invalidRequest
							: ({ outcome: "failure", reason: "transport" } as const),
				}),
			)
		: Effect.succeed(invalidRequest);
