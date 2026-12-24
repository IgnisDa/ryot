import type { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { userSettingsRecipe } from "@ryot-io/ryotql-recipes/user-settings";
import { Effect } from "effect";

import {
	defineKernelMutation,
	defineKernelQuery,
	type KernelOperationContext,
	runHostGroup,
} from "#/host-services";

export const homeAccountQuery = defineKernelQuery(
	({ client }) => client.data.query(userSettingsRecipe, {}),
	{ cancelOnUnmount: true },
);

export const dismissGettingStartedMutation = defineKernelMutation(({ client, hostServices }) =>
	runHostGroup(hostServices, "account", (group) => group.dismissGettingStarted()).pipe(
		Effect.tap(() => client.mutationCompleted.refresh),
	),
);

export const settleTimeZoneMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<TimeZone>) =>
		runHostGroup(hostServices, "account", (group) =>
			group.updatePreferences({ payload: { reportingTimeZone: input } }),
		).pipe(Effect.tap(() => client.mutationCompleted.refresh)),
);
