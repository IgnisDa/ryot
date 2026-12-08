import type { WorkoutSetLot } from "../shared/workout-set";
import type { FitnessText } from "./messages";

type SetLotPresentation = {
	readonly tag: string | undefined;
	readonly tone: string | undefined;
	readonly badge: "danger" | "neutral" | "outline";
};

export const setLots: Record<WorkoutSetLot, SetLotPresentation> = {
	drop: { tag: "D", badge: "neutral", tone: "text-info" },
	failure: { tag: "F", badge: "danger", tone: "text-danger" },
	normal: { tag: undefined, tone: undefined, badge: "neutral" },
	warm_up: { tag: "W", badge: "outline", tone: "text-warning" },
};

export const setLotLabel = (text: FitnessText, lot: WorkoutSetLot) =>
	text("client.set-lot.label", { lot });

export const setLotName = (text: FitnessText, lot: WorkoutSetLot) =>
	text("client.set-lot.name", { lot });

export const setLabels = (lots: readonly (null | undefined | WorkoutSetLot)[]) => {
	let working = 0;
	return lots.map((lot) => {
		const tag = setLots[lot ?? "normal"].tag;
		if (tag !== undefined) {
			return tag;
		}
		working += 1;
		return String(working);
	});
};
