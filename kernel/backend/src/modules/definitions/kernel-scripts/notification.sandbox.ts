import { defineAutomation, signalNotification } from "@ryot-app/plugin-backend-sdk/automation";
import { Schema } from "@ryot-app/plugin-kit/effect";
import { isMessage } from "@ryot-app/plugin-kit/messages";

import { catalogMessage } from "./shared/messages.generated";

/** The kernel stamps its own namespace only on local messages, so a stamped definition name passes through. */
const MessageProperty = Schema.Unknown.pipe(Schema.refine(isMessage));

const notification = signalNotification({
	"integration.disabled": {
		properties: Schema.Struct({ providerName: MessageProperty }),
		notify: ({ providerName }) =>
			catalogMessage("notification.integration-disabled", { provider: providerName }),
	},
	"reminder.due": {
		properties: Schema.Struct({
			dueAt: Schema.String,
			message: Schema.String,
			entityId: Schema.String,
			timezone: Schema.String,
		}),
		notify: ({ dueAt, message, entityId, timezone }) =>
			catalogMessage("notification.reminder-due", {
				message,
				timeZone: timezone,
				entityTitle: { entityId },
				dueAt: { timeZone: timezone, date: new Date(dueAt) },
			}),
	},
});

export default defineAutomation({
	run: notification.run,
	name: "Signal Notification",
	slug: "automation.notification",
	trigger: {
		targets: notification.targets,
		inputProjection: {
			signal: { properties: ["providerName", "message", "entityId", "dueAt", "timezone"] },
		},
	},
});
