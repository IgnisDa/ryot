import type {
	TrackerAnswers,
	TrackerDefinition,
	TrackerEdit,
	TrackerField,
} from "@ryot-io/contract/modules/applications/trackers";
import type { AppPropertyDefinition } from "@ryot-io/contract/schema/property-schema";
import { decodePropertyValues } from "@ryot-io/contract/schema/property-values";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { Result } from "effect";

const uniqueIds = (items: readonly { readonly id: string }[]) =>
	new Set(items.map((item) => item.id)).size === items.length;
const retire = <T extends { retired: boolean }>(value: T) => ({ ...value, retired: true });
export const restoreDesign = (
	latest: TrackerDefinition,
	previous: null | TrackerDefinition,
): TrackerDefinition => {
	const revision = latest.revision + 1;
	if (!previous) {
		return { ...latest, revision, retired: true };
	}
	const fields = previous.fields.map((field) => {
		const added =
			latest.fields
				.find((row) => row.id === field.id)
				?.options.filter((option) => !field.options.some((old) => old.id === option.id)) ?? [];
		return { ...field, options: [...field.options, ...added.map(retire)] };
	});
	const added = latest.fields.filter(
		(field) => !previous.fields.some((old) => old.id === field.id),
	);
	return { ...previous, revision, fields: [...fields, ...added.map(retire)] };
};
export const validDesign = (edit: TrackerEdit, existing: readonly TrackerDefinition[]) => {
	const { design, retired, expectedRevision } = edit;
	const previous = existing.find((row) => row.id === design.id);
	if ((previous?.revision ?? 0) !== expectedRevision || (!previous && retired)) {
		return false;
	}
	if (previous && previous.itemTypeId !== design.itemTypeId) {
		return false;
	}
	if (
		existing.some(
			(row) =>
				row.id !== design.id &&
				row.itemTypeId === design.itemTypeId &&
				row.itemName !== design.itemName,
		)
	) {
		return false;
	}
	if (
		design.hintFieldId !== null &&
		!design.fields.some((field) => !field.retired && field.id === design.hintFieldId)
	) {
		return false;
	}
	if (design.map && !design.fields.some((f) => !f.retired && f.kind === "location")) {
		return false;
	}
	if (
		design.revisitFieldId &&
		!design.fields.some((f) => !f.retired && f.kind === "boolean" && f.id === design.revisitFieldId)
	) {
		return false;
	}
	return validFields(design.fields, previous?.fields, true);
};
export const validFields = (
	fields: readonly TrackerField[],
	previous: readonly TrackerField[] = [],
	journal = false,
) =>
	uniqueIds(fields) &&
	previous.every((field) => fields.some((next) => next.id === field.id)) &&
	fields.every((field) => {
		const old = previous.find((item) => item.id === field.id);
		const choice = field.kind === "choice" || field.kind === "multiple";
		return (
			(journal || !structured(field)) &&
			!Object.hasOwn(Object.prototype, field.id) &&
			(field.kind === "rating") === (field.maximum !== null) &&
			uniqueIds(field.options) &&
			(choice
				? field.retired || field.options.some((item) => !item.retired)
				: !field.options.length) &&
			(!old ||
				(old.kind === field.kind &&
					old.maximum === field.maximum &&
					old.options.every((option) => field.options.some((next) => next.id === option.id))))
		);
	});
const structured = (field: TrackerField) =>
	["links", "photos", "ratings", "location"].includes(field.kind);
export const photoIds = (answers: TrackerAnswers) =>
	Object.values(answers).flatMap((value) =>
		typeof value === "object" && "kind" in value && value.kind === "photos" ? value.ids : [],
	);
export const validLocalDate = (value: string | undefined) => {
	if (value === undefined) {
		return true;
	}
	const date = new Date(value);
	return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
const property = (field: TrackerField): AppPropertyDefinition => {
	const base = { description: "", label: field.name };
	if (field.kind === "text") {
		return { ...base, type: "string" };
	}
	if (field.kind === "rating") {
		return { ...base, type: "integer", validation: { minimum: 1, maximum: field.maximum ?? 1 } };
	}
	if (field.kind === "number" || field.kind === "boolean" || field.kind === "date") {
		return { ...base, type: field.kind };
	}
	const item: AppPropertyDefinition = {
		...base,
		type: "enum",
		choices: {
			kind: "static",
			values: field.options.map((option) => ({ value: option.id, label: option.name })),
		},
	};
	return field.kind === "multiple" ? { ...base, items: item, type: "array" } : item;
};
export const validAnswers = (
	definition: Pick<TrackerDefinition, "fields">,
	answers: TrackerAnswers,
	previous?: TrackerAnswers,
	restore = false,
) => {
	const fields = Object.fromEntries(
		definition.fields.filter((f) => !structured(f)).map((field) => [field.id, property(field)]),
	);
	const ordinary = Object.fromEntries(
		Object.entries(answers).filter(([key]) => Object.hasOwn(fields, key)),
	);
	const photos = photoIds(answers);
	if (new Set(photos).size !== photos.length) {
		return false;
	}
	if (
		Object.keys(answers).some((key) => !definition.fields.some((f) => f.id === key)) ||
		Result.isFailure(decodePropertyValues({ fields, unknownKeys: "strict" }, ordinary))
	) {
		return false;
	}
	return definition.fields.every((field) => {
		const value = answers[field.id];
		const old = previous?.[field.id];
		if (!restore && field.retired) {
			return stableStringify(value ?? null) === stableStringify(old ?? null);
		}
		if (value === undefined) {
			return true;
		}
		if (structured(field)) {
			if (typeof value !== "object" || !("kind" in value) || value.kind !== field.kind) {
				return false;
			}
			if (value.kind === "ratings") {
				return uniqueIds(value.rows);
			}
			if (value.kind === "links") {
				return new Set(value.entries.map((e) => e.key)).size === value.entries.length;
			}
			return true;
		}
		if (field.kind === "date" && typeof value === "string") {
			return validLocalDate(value);
		}
		if (field.kind !== "choice" && field.kind !== "multiple") {
			return true;
		}
		const ids = Array.isArray(value) ? value : [value];
		return (
			new Set(ids).size === ids.length &&
			ids.every((id) =>
				field.options.some(
					(option) =>
						option.id === id &&
						(restore || !option.retired || old === id || (Array.isArray(old) && old.includes(id))),
				),
			)
		);
	});
};
