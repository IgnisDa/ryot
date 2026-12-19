import type { TrackerAnswers, TrackerField } from "@ryot-io/contract/modules/applications/trackers";
import {
	entryFields,
	type PublishedColumn,
	type PublishedValue,
} from "@ryot-io/contract/modules/publishing/schemas";
import type { UserId } from "@ryot-io/contract/schema/brands";
import type { DisplayText } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Effect } from "effect";

import { ApplicationsRepository } from "./repository";

type EntryField = {
	readonly id: string;
	readonly maximum?: number;
	readonly label: DisplayText;
	readonly value: PublishedValue;
	readonly photoIds?: readonly string[];
	readonly type: PublishedColumn["type"];
	readonly choices?: Readonly<Record<string, string>>;
};

const simpleTypes = { text: "text", date: "date", number: "number", boolean: "boolean" } as const;

const answerField = (
	field: TrackerField,
	answer: undefined | TrackerAnswers[string],
): null | EntryField => {
	const base = { label: field.name, id: `answer/${field.id}` };
	const choices = Object.fromEntries(field.options.map(({ id, name }) => [id, name]));
	if (field.retired || answer === undefined) {
		return null;
	}
	if (typeof answer === "object") {
		if ("kind" in answer) {
			if (answer.kind === "photos") {
				return { ...base, value: null, type: "text-list", photoIds: answer.ids };
			}
			return answer.kind === "location"
				? { ...base, type: "location", value: `${answer.latitude}, ${answer.longitude}` }
				: null;
		}
		return field.kind === "multiple"
			? { ...base, choices, value: answer, type: "enum-list" }
			: null;
	}
	switch (field.kind) {
		case "text":
		case "date":
		case "number":
		case "boolean":
			return { ...base, value: answer, type: simpleTypes[field.kind] };
		case "links":
		case "photos":
		case "ratings":
		case "location":
		case "multiple":
			break;
		case "choice":
			return { ...base, choices, type: "enum", value: answer };
		case "rating":
			return { ...base, value: answer, type: "rating", maximum: field.maximum ?? 5 };
	}
	return null;
};

/** Reads one tracker entry field by field, so a page reveals only the answers chosen for it. */
export const makeEntryProjection = Effect.gen(function* () {
	const repository = yield* ApplicationsRepository.make;
	const read = Effect.fn("EntryProjection.read")(function* (owner: UserId, id: string) {
		const entry = yield* repository.entry(owner, id);
		if (!entry) {
			return null;
		}
		const item = yield* repository.item(owner, entry.itemId);
		const definition = (yield* repository.list(owner)).find(
			(tracker) => tracker.id === entry.trackerId,
		);
		if (!item || !definition) {
			return null;
		}
		const fields: readonly EntryField[] = [
			{ type: "text", value: item.name, id: entryFields.name, label: definition.itemName },
			{
				type: "date",
				id: entryFields.date,
				label: kernelMessage("publishing.field.date"),
				value: entry.localDate ?? entry.occurredAt.toISOString().slice(0, 10),
			},
			...definition.fields.flatMap((field) => answerField(field, entry.answers[field.id]) ?? []),
		];
		return { fields, title: definition.entryName };
	});
	const photo = Effect.fn("EntryProjection.photo")(function* (
		owner: UserId,
		entryId: string,
		id: string,
	) {
		const row = yield* repository.getPhoto(owner, id);
		return row?.entryId === entryId ? `data:image/jpeg;base64,${row.thumbnail}` : null;
	});
	return { read, photo };
});
