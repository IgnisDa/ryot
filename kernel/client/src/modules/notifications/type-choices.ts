import {
	kernelNotificationType,
	type NotificationType,
} from "@ryot-io/contract/modules/notifications/types";
import type { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { SignalNotificationType } from "@ryot-io/ryotql-recipes/notification-types";
import { sortBy } from "@ryot-io/ts-utils/lodash";

type NamedNotificationType = { readonly name: Message; readonly type: NotificationType };

type NotificationTypeGroup = {
	readonly name: Message;
	readonly pluginId: NotificationType["pluginId"];
	readonly types: readonly NamedNotificationType[];
};

const isSameType = (left: NotificationType, right: NotificationType) =>
	left.slug === right.slug && left.pluginId === right.pluginId;

export const isNotificationTypeOn = (
	disabledTypes: readonly NotificationType[],
	type: NotificationType,
) => !disabledTypes.some((disabled) => isSameType(disabled, type));

export const withNotificationType = (
	disabledTypes: readonly NotificationType[],
	type: NotificationType,
	isOn: boolean,
) => {
	const others = disabledTypes.filter((disabled) => !isSameType(disabled, type));
	return isOn ? others : [...others, type];
};

/** The kernel's notifications first, then each plugin's. */
export const notificationTypeGroups = (
	signals: readonly SignalNotificationType[],
): readonly NotificationTypeGroup[] => {
	const kernelTypes: NamedNotificationType[] = [
		{
			type: kernelNotificationType("reminder.due"),
			name: kernelMessage("client.settings.section.reminders"),
		},
		{
			type: kernelNotificationType("plugin.update-pending"),
			name: kernelMessage("client.notifications.types.plugin-update"),
		},
	];
	const plugins = new Map<string, NotificationTypeGroup & { types: NamedNotificationType[] }>();
	for (const { name, slug, pluginId, pluginName } of signals) {
		const named = { name, type: { slug, pluginId } };
		if (pluginId === null) {
			kernelTypes.push(named);
			continue;
		}
		const group = plugins.get(pluginId);
		if (group !== undefined) {
			group.types.push(named);
		} else if (pluginName !== null) {
			plugins.set(pluginId, { pluginId, types: [named], name: pluginName });
		}
	}
	return [
		{
			pluginId: null,
			types: kernelTypes,
			name: kernelMessage("client.notifications.types.general"),
		},
		...sortBy([...plugins.values()], ({ pluginId }) => pluginId),
	];
};
