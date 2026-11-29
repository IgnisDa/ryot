import { Effect } from "effect";

import type { RyotManageRemindersRequest } from "../client/adapter";
import { createRyotMutation } from "./definitions";
import { useRyotMutation } from "./hooks";
import { useRyotSchedule } from "./provider";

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
