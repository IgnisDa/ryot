import {
	NotificationChannelKind,
	NotificationType,
} from "@ryot-io/contract/modules/notifications/types";
import { NotificationChannelId } from "@ryot-io/contract/schema/brands";
import type { Recipe } from "@ryot-io/ryotql";
import {
	column,
	defineRecipe,
	descending,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { Result, Schema } from "effect";

import { IsoDateString } from "./codecs";

export const notificationChannelsRecipe = (() => {
	const notificationChannel = table("notificationChannel", "notificationChannel");
	return defineRecipe({
		map: ({ notificationChannels }) => Result.succeed(notificationChannels),
		queries: {
			notificationChannels: selectedRows(notificationChannel, {
				limit: 20,
				orderBy: [
					descending(column(notificationChannel, "createdAt")),
					descending(column(notificationChannel, "id")),
				],
				selection: {
					id: selectedField(column(notificationChannel, "id"), NotificationChannelId),
					createdAt: selectedField(column(notificationChannel, "createdAt"), IsoDateString),
					updatedAt: selectedField(column(notificationChannel, "updatedAt"), IsoDateString),
					isDisabled: selectedField(column(notificationChannel, "isDisabled"), Schema.Boolean),
					description: selectedField(column(notificationChannel, "description"), Schema.String),
					channel: selectedField(column(notificationChannel, "channel"), NotificationChannelKind),
					disabledTypes: selectedField(
						column(notificationChannel, "disabledTypes"),
						Schema.Array(NotificationType),
					),
				},
			}),
		},
	});
})();

export type NotificationChannelSummary = NotificationChannelsResult["items"][number];

export type NotificationChannelsResult = Recipe.Success<typeof notificationChannelsRecipe>;
