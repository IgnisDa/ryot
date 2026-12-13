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

export const journalImage =
	"/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAAqADAAQAAAABAAAAAQAAAAD/wAARCAABAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9sAQwACAgICAgIDAgIDBQMDAwUGBQUFBQYIBgYGBgYICggICAgICAoKCgoKCgoKDAwMDAwMDg4ODg4PDw8PDw8PDw8P/9sAQwECAgIEBAQHBAQHEAsJCxAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ/90ABAAB/9oADAMBAAIRAxEAPwD8S6KKKzND/9k=";
