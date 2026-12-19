import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { ReportEntityOutcome } from "@ryot-io/plugin-client-contract";
import type { MenuItem } from "@ryot-io/plugin-ui-sdk";
import { Effect } from "effect";

import type { RyotManageRemindersRequest, RyotReportEntityRequest } from "../client/adapter";
import { createRyotMutation } from "./definitions";
import { useRyotMutation } from "./hooks";
import { useRyot, useRyotSchedule } from "./provider";

export const useHostScreen = () => {
	const schedule = useRyotSchedule();
	return <Outcome>(
		screen: Effect.Effect<Outcome, unknown>,
		onOutcome?: (outcome: Outcome) => void,
	) =>
		schedule.run(
			screen.pipe(
				Effect.tap((outcome) => Effect.sync(() => onOutcome?.(outcome))),
				Effect.ignore,
			),
			() => undefined,
		);
};

const manageReminders = createRyotMutation<RyotManageRemindersRequest, void>(({ input, client }) =>
	client.screens.manageReminders(input).pipe(Effect.asVoid),
);

export const useManageReminders = () => useRyotMutation(manageReminders);

const reportEntity = createRyotMutation<RyotReportEntityRequest, ReportEntityOutcome>(
	({ input, client }) => client.screens.reportEntity(input),
);

export const useReportEntity = () => useRyotMutation(reportEntity);

export function useShareItem(entityId: string): MenuItem {
	const client = useRyot();
	const t = useT();
	return {
		key: "share",
		icon: "share",
		label: t(kernelMessage("common.action.share")),
		onSelect: () => client.navigation.push({ entityId, kind: "share", collection: false }),
	};
}
