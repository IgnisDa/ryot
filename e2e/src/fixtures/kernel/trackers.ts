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
export const diaryWithGuest: TrackerDesign = {
	...diary,
	fields: [
		...diary.fields,
		{
			id: "friend",
			name: "Guest",
			maximum: null,
			kind: "choice",
			retired: false,
			options: [{ id: "maya", name: "Maya", retired: false }],
		},
	],
};
export const designCode = (design: TrackerDesign, expectedRevision: number) =>
	`const change=await ryot.call("kernel:application.tracker.preview",${stableStringify({ design, retired: false, expectedRevision })});return await ryot.call("kernel:application.tracker.apply",change);`;

const question = { options: [], maximum: null, retired: false };
export const places: TrackerDesign = {
	...diary,
	map: true,
	id: "places",
	name: "Places",
	itemName: "Place",
	itemTypeId: "place",
	hintFieldId: "dishes",
	revisitFieldId: "return",
	fields: [
		{ ...question, id: "dishes", name: "Dishes", kind: "ratings" },
		{ ...question, id: "return", kind: "boolean", name: "Visit again" },
		{ ...question, id: "pin", kind: "location", name: "Location" },
		{ ...question, id: "images", kind: "photos", name: "Photos" },
		{ ...question, id: "notes", kind: "text", name: "Notes" },
	],
};
