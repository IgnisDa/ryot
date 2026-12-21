import type { ContractRequest } from "@ryot-io/contract/client";
import type { ReminderCommandResult } from "@ryot-io/contract/modules/reminders/schemas";
import { createRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import type { Recipe } from "@ryot-io/ryotql";
import {
	reminderDeliveriesRecipe,
	type ReminderDeliveriesResult,
} from "@ryot-io/ryotql-recipes/notification-delivery";
import {
	reminderReadinessRecipe,
	remindersRecipe,
	type RemindersResult,
} from "@ryot-io/ryotql-recipes/reminders";
import { Effect, Schema } from "effect";

import { AuthenticatedApi, bindAuthenticatedGroup } from "#/api/authenticated";
import type { AuthenticatedApiError } from "#/api/authenticated";
import {
	defineKernelMutation,
	defineKernelQuery,
	type KernelOperationContext,
	runHostGroup,
} from "#/host-services";

class RemindersLoadError extends Schema.TaggedError<
	RemindersLoadError,
	{ readonly brand: unique symbol }
>()("RemindersLoadError", { cause: Schema.Unknown }) {}

export const remindersQuery = createRyotQuery<
	Recipe.Arguments<typeof remindersRecipe> & { readonly after?: string; readonly limit?: number },
	RemindersResult,
	RemindersLoadError
>(
	({ input, client }) =>
		client.data
			.query(
				remindersRecipe,
				{ states: input.states, entityId: input.entityId },
				{ pages: { reminders: { after: input.after, limit: input.limit } } },
			)
			.pipe(Effect.mapError((cause) => new RemindersLoadError({ cause }))),
	{ cancelOnUnmount: true },
);

export const reminderReadinessQuery = defineKernelQuery(
	({ client, hostServices }) =>
		Effect.all(
			{
				channels: client.data.query(reminderReadinessRecipe, {}),
				configuration: runHostGroup(hostServices, "reminders", (group) =>
					group.deliveryConfiguration(),
				),
			},
			{ concurrency: 2 },
		).pipe(Effect.mapError((cause) => new RemindersLoadError({ cause }))),
	{ cancelOnUnmount: true },
);

export const reminderDeliveriesQuery = createRyotQuery<
	Recipe.Arguments<typeof reminderDeliveriesRecipe> & {
		readonly after?: string;
		readonly limit?: number;
	},
	ReminderDeliveriesResult
>(
	({ input, client }) =>
		client.data.query(
			reminderDeliveriesRecipe,
			{ reminderId: input.reminderId },
			{ pages: { deliveries: { limit: input.limit, after: input.after } } },
		),
	{ cancelOnUnmount: true },
);

export type ReminderCommand = {
	[Action in "edit" | "create" | "cancel" | "remove"]: {
		readonly action: Action;
		readonly request: ContractRequest<"reminders", Action>;
	};
}["edit" | "create" | "cancel" | "remove"];

export const reminderCommandMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<ReminderCommand>) => {
		const runReminders = bindAuthenticatedGroup(
			hostServices.runtime.runSync(AuthenticatedApi),
			"reminders",
		);
		let command: Effect.Effect<ReminderCommandResult, AuthenticatedApiError>;
		switch (input.action) {
			case "edit":
				command = runReminders(hostServices.scope, (group) => group.edit(input.request));
				break;
			case "create":
				command = runReminders(hostServices.scope, (group) => group.create(input.request));
				break;
			case "cancel":
				command = runReminders(hostServices.scope, (group) => group.cancel(input.request));
				break;
			case "remove":
				command = runReminders(hostServices.scope, (group) => group.remove(input.request));
				break;
		}
		return command.pipe(Effect.tap(() => client.mutationCompleted.refresh));
	},
);
