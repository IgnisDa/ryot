import type { CreateNotificationChannelBody } from "@ryot-io/contract/modules/notifications/schemas";
import { NotificationChannelId } from "@ryot-io/contract/schema/brands";
import { createRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { notificationChannelsRecipe } from "@ryot-io/ryotql-recipes/notification-channels";
import {
	notificationOutcomeRecipe,
	type NotificationOutcomeResult,
} from "@ryot-io/ryotql-recipes/notification-delivery";
import { Context, Effect, Layer, Schema } from "effect";

import { NotificationsApi } from "#/api/notifications";
import { PublicApi } from "#/api/public";
import type { KernelRyotClient } from "#/api/ryot-client";
import {
	defineKernelMutation,
	defineKernelQuery,
	type KernelOperationContext,
} from "#/host-services";

const NOTIFICATION_CHANNELS_PAGE_SIZE = 20;

type NotificationChannelsClient = Pick<KernelRyotClient, "data">;

class NotificationDeliveryLoadError extends Schema.TaggedError<
	NotificationDeliveryLoadError,
	{ readonly brand: unique symbol }
>()("NotificationDeliveryLoadError", { cause: Schema.Unknown }) {}

class NotificationChannelsLoadError extends Schema.TaggedError<
	NotificationChannelsLoadError,
	{ readonly brand: unique symbol }
>()("NotificationChannelsLoadError", { cause: Schema.Unknown }) {}

export const notificationOutcomeQuery = createRyotQuery<
	string,
	NotificationOutcomeResult,
	NotificationDeliveryLoadError
>(
	({ input, client }) =>
		client.data
			.query(notificationOutcomeRecipe, { id: input })
			.pipe(Effect.mapError((cause) => new NotificationDeliveryLoadError({ cause }))),
	{ cancelOnUnmount: true },
);

export class NotificationChannelsService extends Context.Service<NotificationChannelsService>()(
	"@ryot-io/kernel-client/modules/notifications/service/NotificationChannelsService",
	{
		make: Effect.sync(() => {
			const loadChannels = Effect.fn("NotificationChannelsService.loadChannels")(function* (
				client: NotificationChannelsClient,
				after: string | undefined,
			) {
				return yield* client.data
					.query(
						notificationChannelsRecipe,
						{},
						{ pages: { notificationChannels: { after, limit: NOTIFICATION_CHANNELS_PAGE_SIZE } } },
					)
					.pipe(Effect.mapError((cause) => new NotificationChannelsLoadError({ cause })));
			});

			return { loadChannels };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}

export const notificationChannelsQuery = defineKernelQuery(
	({ input, client, hostServices }: KernelOperationContext<string | undefined>) =>
		hostServices.runtime.runSync(NotificationChannelsService).loadChannels(client, input),
	{ cancelOnUnmount: true },
);

export const notificationSmtpEnabledQuery = defineKernelQuery(
	({ hostServices }) =>
		hostServices.runtime
			.runSync(PublicApi)
			.getSystemConfig(hostServices.scope.serverUrl)
			.pipe(
				Effect.match({
					onFailure: () => false,
					onSuccess: (config) => config.notifications.smtpEnabled,
				}),
			),
	{ cancelOnUnmount: true },
);

export const testNotificationChannelsMutation = defineKernelMutation(({ client, hostServices }) =>
	hostServices.runtime
		.runSync(NotificationsApi)
		.testChannels(hostServices.scope)
		.pipe(Effect.tap(() => client.mutationCompleted.refresh)),
);

export const createNotificationChannelMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<CreateNotificationChannelBody>) =>
		hostServices.runtime
			.runSync(NotificationsApi)
			.createChannel(hostServices.scope, { payload: input })
			.pipe(Effect.tap(() => client.mutationCompleted.refresh)),
);

export const updateNotificationChannelMutation = defineKernelMutation(
	({
		input,
		client,
		hostServices,
	}: KernelOperationContext<{ readonly id: string; readonly isDisabled: boolean }>) =>
		hostServices.runtime
			.runSync(NotificationsApi)
			.updateChannel(hostServices.scope, {
				payload: { isDisabled: input.isDisabled },
				params: { channelId: NotificationChannelId.make(input.id) },
			})
			.pipe(Effect.tap(() => client.mutationCompleted.refresh)),
);

export const deleteNotificationChannelMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<string>) =>
		hostServices.runtime
			.runSync(NotificationsApi)
			.deleteChannel(hostServices.scope, {
				params: { channelId: NotificationChannelId.make(input) },
			})
			.pipe(Effect.tap(() => client.mutationCompleted.refresh)),
);
