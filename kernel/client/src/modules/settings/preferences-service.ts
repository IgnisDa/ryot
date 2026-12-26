import type {
	UserPreferences,
	UserPreferencesPatch,
} from "@ryot-io/contract/schema/user-preferences";
import { createRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { userSettingsRecipe } from "@ryot-io/ryotql-recipes/user-settings";
import { Effect } from "effect";

import { defineKernelMutation, type KernelOperationContext, runHostGroup } from "#/host-services";
import { EntityWatchService } from "#/modules/entity-watches/service";

export const preferencesQuery = createRyotQuery<void, UserPreferences>(({ client }) =>
	Effect.map(client.data.query(userSettingsRecipe, {}), (settings) => settings.preferences),
);

export const initializeInterfaceLocaleMutation = defineKernelMutation(
	({ hostServices, input: locale }: KernelOperationContext<string>) =>
		runHostGroup(hostServices, "account", (group) =>
			group.initializeInterfaceLocale({ payload: { locale } }),
		),
);

export const updatePreferencesMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<UserPreferencesPatch>) =>
		runHostGroup(hostServices, "account", (group) =>
			group.updatePreferences({ payload: input }),
		).pipe(
			Effect.tap(() =>
				input.contentLanguage === undefined
					? Effect.void
					: Effect.sync(() =>
							hostServices.runtime.runSync(EntityWatchService).reconnect(hostServices.scope),
						),
			),
			Effect.tap(() => client.mutationCompleted.refresh),
		),
);
