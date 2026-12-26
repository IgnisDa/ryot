import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { StatusMessage } from "@ryot-io/plugin-ui-sdk";

import { RUN_POLL_MS, useRunPolling } from "#/modules/ui/run/use-run-polling";

import { notificationOutcomeQuery } from "./service";

const outcomeLabels = {
	failed: kernelMessage("client.notifications.outcome.failed"),
	partial: kernelMessage("client.notifications.outcome.partial"),
	unknown: kernelMessage("client.notifications.outcome.unknown"),
	accepted: kernelMessage("client.notifications.outcome.accepted"),
	"not-sent": kernelMessage("client.notifications.outcome.not-sent"),
};

export function NotificationTestOutcome(props: { readonly id: string }) {
	const t = useT();
	const outcome = useRyotQuery(notificationOutcomeQuery, props.id);
	useRunPolling({
		intervalMs: RUN_POLL_MS,
		refresh: outcome.refetch,
		enabled: outcome.data?.state === "admitted",
	});
	const result = outcome.data;
	let detail: Message = kernelMessage("client.notifications.outcome.queued");
	let tone: "error" | "pending" | "success" = "pending";
	if (outcome.isError) {
		tone = "error";
		detail = kernelMessage("client.notifications.outcome.load-failed");
	} else if (result?.outcome) {
		tone = result.outcome === "accepted" ? "success" : "error";
		detail =
			result.reason === "no-enabled-channels"
				? kernelMessage("client.notifications.outcome.no-channels")
				: outcomeLabels[result.outcome];
	}
	return (
		<StatusMessage tone={tone} className="text-body">
			{t(detail)}
		</StatusMessage>
	);
}
