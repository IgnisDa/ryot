import { defineAutomation, signalNotification } from "@ryot-io/plugin-backend-sdk/automation";
import { Schema } from "@ryot-io/plugin-kit/effect";
import { isMessage } from "@ryot-io/plugin-kit/messages";

import { catalogMessage } from "./shared/messages.generated";

/** The kernel stamps its own namespace only on local messages, so a stamped definition name passes through. */
const MessageProperty = Schema.Unknown.pipe(Schema.refine(isMessage));

const notification = signalNotification({
	"integration.disabled": {
		properties: Schema.Struct({ providerName: MessageProperty }),
		notify: ({ providerName }) =>
			catalogMessage("notification.integration-disabled", { provider: providerName }),
	},
});

export default defineAutomation({
	run: notification.run,
	name: "Signal Notification",
	slug: "automation.notification",
	trigger: {
		targets: notification.targets,
		inputProjection: { signal: { properties: ["providerName"] } },
	},
});
