import type {
	UserPreferences,
	UserPreferencesPatch,
} from "@ryot-io/contract/schema/user-preferences";
import { createRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { userSettingsRecipe } from "@ryot-io/ryotql-recipes/user-settings";
import { Effect } from "effect";

import { AccountApi } from "#/api/account";
import { defineKernelMutation, type KernelOperationContext } from "#/host-services";
import { EntityWatchService } from "#/modules/entity-watches/service";

export const preferencesQuery = createRyotQuery<void, UserPreferences>(({ client }) =>
	Effect.map(client.data.query(userSettingsRecipe, {}), (settings) => settings.preferences),
);

export const initializeInterfaceLocaleMutation = defineKernelMutation(
	({ hostServices, input: locale }: KernelOperationContext<string>) =>
		hostServices.runtime
			.runSync(AccountApi)
			.initializeInterfaceLocale(hostServices.scope, { payload: { locale } }),
);

export const updatePreferencesMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<UserPreferencesPatch>) =>
		hostServices.runtime
			.runSync(AccountApi)
			.updatePreferences(hostServices.scope, { payload: input })
			.pipe(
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
