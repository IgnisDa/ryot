import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { ReportEntityOutcome } from "@ryot-io/plugin-client-contract";
import type { MenuItem } from "@ryot-io/plugin-ui-sdk";
import { Effect } from "effect";

import type {
	RyotManageRemindersRequest,
	RyotReportEntityRequest,
	RyotShareRequest,
} from "../client/adapter";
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

/** Opens the window for sharing a list, an item or a number over the current screen. */
export const useShare = () => {
	const client = useRyot();
	const open = useHostScreen();
	return (target: RyotShareRequest["target"]) => void open(client.screens.share({ target }));
};

/** Share as a menu item, named as it is everywhere else. */
export const useShareAction = (target: RyotShareRequest["target"]): MenuItem => {
	const share = useShare();
	const t = useT();
	return {
		key: "share",
		icon: "share",
		onSelect: () => share(target),
		label: t(kernelMessage("common.action.share")),
	};
};
