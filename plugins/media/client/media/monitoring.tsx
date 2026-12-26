import {
	createRyotBackgroundSubmission,
	useBackgroundSubmission,
} from "@ryot-io/plugin-client-sdk/react";
import type { LocalMessage } from "@ryot-io/plugin-kit/messages";
import { type MenuItem, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { useState } from "react";

import { catalogMessage } from "../../shared/messages.generated";
import {
	mediaMonitoringDisableContract,
	mediaMonitoringEnableContract,
} from "../../shared/operation-contracts";
import { useMediaMessages } from "../messages";

type MonitoringTarget = { readonly entityId: string; readonly label: LocalMessage };

const enableMonitoring = createRyotBackgroundSubmission({
	contract: mediaMonitoringEnableContract,
	label: (input: MonitoringTarget) => input.label,
	input: ({ input }: { readonly input: MonitoringTarget }) => ({ entityIds: [input.entityId] }),
});

const disableMonitoring = createRyotBackgroundSubmission({
	contract: mediaMonitoringDisableContract,
	label: (input: MonitoringTarget) => input.label,
	input: ({ input }: { readonly input: MonitoringTarget }) => ({ entityIds: [input.entityId] }),
});

export function useMediaMonitoring(props: {
	readonly entityId: string;
	readonly monitored: boolean;
}) {
	const text = useMediaMessages();
	const enable = useBackgroundSubmission(enableMonitoring);
	const disable = useBackgroundSubmission(disableMonitoring);
	const [optimistic, setOptimistic] = useState<null | boolean>(null);
	const latest = optimistic === false ? disable : enable;
	const rolledBack = latest.last?.status === "failed" || latest.error !== null;
	if (optimistic !== null && optimistic === props.monitored) {
		setOptimistic(null);
	}
	const monitored = optimistic === null || rolledBack ? props.monitored : optimistic;
	const item: MenuItem = {
		key: "monitoring",
		disabled: enable.isSending || disable.isSending,
		label: monitored ? text("monitoring.stop") : text("monitoring.menu"),
		...(monitored ? {} : { title: text("monitoring.title") }),
		onSelect: () => {
			setOptimistic(!monitored);
			(monitored ? disable : enable).submit({
				entityId: props.entityId,
				label: catalogMessage(monitored ? "monitoring.stopped" : "monitoring.started"),
			});
		},
	};
	return {
		item,
		error:
			optimistic !== null && rolledBack ? (
				<StatusMessage tone="error" className="text-label">
					{text("monitoring.failed")}
				</StatusMessage>
			) : null,
	};
}
