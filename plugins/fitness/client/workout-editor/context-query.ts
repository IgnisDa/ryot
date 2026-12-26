import { type RyotClient, RyotClientError } from "@ryot-io/plugin-client-sdk";
import { createRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { isEntitled } from "@ryot-io/plugin-kit/schema";

import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { WorkoutPreferenceSettingsSchema } from "../../shared/workout-editor-preferences";
import type { WorkoutEditorContext } from "./controller-types";

export const loadWorkoutEditorContext = (client: RyotClient) =>
	Effect.all(
		{
			account: client.account,
			settings: client
				.userSettings(client.pluginIdentity(PLUGIN_PACKAGE_ID).pluginId)
				.pipe(
					Effect.flatMap((settings) =>
						Schema.decodeUnknownEffect(WorkoutPreferenceSettingsSchema)(settings).pipe(
							Effect.mapError(() => new RyotClientError({ reason: "malformed-result" })),
						),
					),
				),
		},
		{ concurrency: "unbounded" },
	).pipe(
		Effect.map(({ account, settings }): WorkoutEditorContext => ({
			settings,
			timeZone: account.preferences.timeZone,
			pro: isEntitled(account.entitlements, "pro"),
		})),
	);

export const workoutEditorContextQuery = createRyotQuery(({ client }) =>
	loadWorkoutEditorContext(client),
);
