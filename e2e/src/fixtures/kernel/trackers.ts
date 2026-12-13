import type { TrackerDesign } from "@ryot-io/contract/modules/applications/trackers";
import { stableStringify } from "@ryot-io/ts-utils/json";

export const diary: TrackerDesign = {
	id: "meals",
	entryName: "Visit",
	name: "Dining diary",
	hintFieldId: "order",
	itemName: "Restaurant",
	itemTypeId: "restaurants",
	fields: [
		{ id: "order", options: [], kind: "text", name: "Order", maximum: null, retired: false },
		{
			options: [],
			id: "return",
			maximum: null,
			retired: false,
			kind: "boolean",
			name: "Would go back",
		},
	],
};
export const designCode = (design: TrackerDesign, expectedRevision: number) =>
	`const change=await ryot.call("kernel:application.tracker.preview",${stableStringify({ design, retired: false, expectedRevision })});return await ryot.call("kernel:application.tracker.apply",change);`;
