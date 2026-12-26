import type { Text } from "@ryot-io/plugin-client-sdk/react";

import type { WorkoutSetLot } from "../shared/workout-set";
import type { FitnessText } from "./messages";

type SetLotPresentation = { readonly tag: string | undefined; readonly tone: string | undefined };

export const setLots: Record<WorkoutSetLot, SetLotPresentation> = {
	drop: { tag: "D", tone: "text-info" },
	failure: { tag: "F", tone: "text-danger" },
	normal: { tag: undefined, tone: undefined },
	warm_up: { tag: "W", tone: "text-warning" },
};

export const setLotLabel = (text: FitnessText, lot: WorkoutSetLot) =>
	text("client.set-lot.label", { lot });

export const setLotName = (text: FitnessText, lot: WorkoutSetLot) =>
	text("client.set-lot.name", { lot });

/** Names each set as its row shows it: working sets count from 1, the others go by their type. */
export const setTitles = (
	text: FitnessText,
	lots: readonly (null | undefined | WorkoutSetLot)[],
): readonly Text[] => {
	let working = 0;
	return lots.map((lot) => {
		if (lot !== null && lot !== undefined && setLots[lot].tag !== undefined) {
			return setLotName(text, lot);
		}
		working += 1;
		return text("client.bulk.set", { index: working });
	});
};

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
