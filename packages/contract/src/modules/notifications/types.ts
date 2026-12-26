import { Schema } from "effect";

import { PluginId } from "../../schema/brands";

export const NotificationChannelKind = Schema.Literals([
	"ntfy",
	"email",
	"gotify",
	"apprise",
	"discord",
	"push_over",
	"push_bullet",
	"push_safer",
	"telegram",
]);

export type NotificationChannelKind = typeof NotificationChannelKind.Type;

export const notificationChannelKinds = NotificationChannelKind.literals;

/** The kernel notifications that no signal announces. */
export const kernelNotificationSlugs = ["reminder.due", "plugin.update-pending"] as const;

/** What a notification is about: a signal, or a kernel notification without one. */
export const NotificationType = Schema.Struct({
	slug: Schema.String,
	pluginId: Schema.NullOr(PluginId),
});

export type NotificationType = typeof NotificationType.Type;

export const kernelNotificationType = (
	slug: (typeof kernelNotificationSlugs)[number],
): NotificationType => ({ slug, pluginId: null });
