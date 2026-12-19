import type { AnswerFormat, EntrySelection } from "@ryot-io/contract/modules/publishing/schemas";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { Effect } from "effect";

import { ApplicationsRepository } from "./repository";

export const makeEntryProjection = Effect.gen(function* () {
	const repository = yield* ApplicationsRepository.make;
	const available = Effect.fnUntraced(function* (owner: UserId, id: string) {
		const entry = yield* Effect.fromNullishOr(yield* repository.entry(owner, id));
		const definition = yield* Effect.fromNullishOr(
			(yield* repository.list(owner)).find((def) => def.id === entry.trackerId),
		);
		const fields = definition.fields.filter(
			(field) =>
				!field.retired &&
				Object.hasOwn(entry.answers, field.id) &&
				field.kind !== "links" &&
				field.kind !== "ratings",
		);
		return { entry, fields, definition };
	});
	const options = Effect.fnUntraced(function* (owner: UserId, id: string) {
		const { fields } = yield* available(owner, id);
		return fields.map(({ name, kind, id: fieldId }) => ({ name, kind, id: fieldId }));
	});
	const capture = Effect.fnUntraced(function* (
		owner: UserId,
		id: string,
		consent: typeof EntrySelection.Type,
		title?: string,
	) {
		const { entry, fields, definition } = yield* available(owner, id);
		const selected = [];
		const row = (
			name: string,
			detail: null | string,
			format: typeof AnswerFormat.Type,
			jpeg?: string,
		) => ({ name, jpeg, format, detail, image: null, subject: id, membershipId: null });
		if (consent.name) {
			const item = yield* Effect.fromNullishOr(yield* repository.item(owner, entry.itemId));
			selected.push(row(definition.itemName, item.name, "text"));
		}
		if (consent.date) {
			selected.push(
				row(
					definition.entryName,
					entry.localDate ?? entry.occurredAt.toISOString().slice(0, 10),
					"date",
				),
			);
		}
		for (const key of new Set(consent.fields)) {
			const field = yield* Effect.fromNullishOr(fields.find((f) => f.id === key));
			const answer = yield* Effect.fromNullishOr(entry.answers[key]);
			if (typeof answer === "object" && "kind" in answer) {
				if (answer.kind === "location" && field.kind === "location") {
					selected.push(row(field.name, `${answer.latitude}, ${answer.longitude}`, "location"));
				}
				if (answer.kind === "photos" && field.kind === "photos") {
					for (const photoId of answer.ids) {
						const photo = yield* Effect.fromNullishOr(yield* repository.getPhoto(owner, photoId));
						if (photo.entryId !== id) {
							return yield* Effect.fail("Missing photo");
						}
						selected.push(row(field.name, null, "photos", photo.thumbnail));
					}
				}
			} else if (field.kind === "choice" || field.kind === "multiple") {
				const values = Array.isArray(answer) ? answer : [answer];
				for (const option of field.options) {
					if (values.includes(option.id)) {
						selected.push(row(field.name, option.name, field.kind));
					}
				}
			} else if (typeof answer !== "object" && field.kind !== "ratings" && field.kind !== "links") {
				selected.push(row(field.name, String(answer), field.kind));
			}
		}
		return { selected, excluded: 0, title: title ?? definition.entryName };
	});
	return { options, capture };
});
