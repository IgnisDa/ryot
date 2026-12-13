import type {
	TrackerDefinition,
	TrackerDesign,
	TrackerEdit,
	TrackerField,
} from "@ryot-io/contract/modules/applications/trackers";

export type FieldKind = TrackerField["kind"];
type FieldOption = TrackerField["options"][number];

const STRUCTURED_KINDS: ReadonlySet<FieldKind> = new Set([
	"links",
	"photos",
	"ratings",
	"location",
]);
export const isStructuredKind = (kind: FieldKind) => STRUCTURED_KINDS.has(kind);
export const FIELD_KINDS: readonly FieldKind[] = [
	"text",
	"number",
	"date",
	"boolean",
	"choice",
	"multiple",
	"rating",
	"ratings",
	"location",
	"photos",
	"links",
];
export const BASIC_FIELD_KINDS = FIELD_KINDS.filter((kind) => !isStructuredKind(kind));
export const FIELD_LIMIT = 32;
export const OPTION_LIMIT = 64;
const DEFAULT_RATING_MAXIMUM = 5;
export const RATING_MINIMUM = 2;
export const RATING_MAXIMUM = 100;

export const hasOptions = (kind: FieldKind) => kind === "choice" || kind === "multiple";

export const newDraft = (createId: () => string): TrackerDesign => ({
	name: "",
	fields: [],
	map: false,
	itemName: "",
	entryName: "",
	id: createId(),
	hintFieldId: null,
	revisitFieldId: null,
	itemTypeId: createId(),
});

export const draftOf = (definition: TrackerDefinition): TrackerDesign => ({
	id: definition.id,
	name: definition.name,
	fields: definition.fields,
	map: definition.map ?? false,
	itemName: definition.itemName,
	entryName: definition.entryName,
	itemTypeId: definition.itemTypeId,
	hintFieldId: definition.hintFieldId,
	revisitFieldId: definition.revisitFieldId ?? null,
});

export const newField = (kind: FieldKind, createId: () => string): TrackerField => ({
	kind,
	name: "",
	options: [],
	id: createId(),
	retired: false,
	maximum: kind === "rating" ? DEFAULT_RATING_MAXIMUM : null,
});

export const withKind = (field: TrackerField, kind: FieldKind): TrackerField => ({
	...field,
	kind,
	options: hasOptions(kind) ? field.options : [],
	maximum: kind === "rating" ? (field.maximum ?? DEFAULT_RATING_MAXIMUM) : null,
});

export const newOption = (createId: () => string): FieldOption => ({
	name: "",
	id: createId(),
	retired: false,
});

export const designFields = (fields: readonly TrackerField[]): TrackerField[] =>
	fields.map((field) => ({
		...field,
		name: field.name.trim(),
		maximum: field.kind === "rating" ? field.maximum : null,
		options: hasOptions(field.kind)
			? field.options.map((option) => ({ ...option, name: option.name.trim() }))
			: [],
	}));

export const hasMapField = (fields: readonly TrackerField[]) =>
	fields.some((field) => field.kind === "location" && !field.retired);

export const filterFields = (fields: readonly TrackerField[]) =>
	fields.filter((field) => field.kind === "boolean" && !field.retired);

export const designOf = ({ map, revisitFieldId, ...draft }: TrackerDesign): TrackerDesign => {
	const fields = designFields(draft.fields);
	const hint = fields.find((field) => field.id === draft.hintFieldId && !field.retired);
	const revisit = filterFields(fields).find((field) => field.id === revisitFieldId);
	return {
		...draft,
		fields,
		name: draft.name.trim(),
		itemName: draft.itemName.trim(),
		entryName: draft.entryName.trim(),
		hintFieldId: hint === undefined ? null : hint.id,
		...(map === true && hasMapField(fields) ? { map } : {}),
		...(revisit === undefined ? {} : { revisitFieldId: revisit.id }),
	};
};

type ItemType = {
	readonly id: string;
	readonly name: string;
	readonly trackers: readonly string[];
};

export const itemTypesOf = (
	catalog: readonly TrackerDefinition[],
	excludeTrackerId: string,
): readonly ItemType[] => {
	const types = new Map<string, { name: string; trackers: string[] }>();
	for (const tracker of catalog) {
		if (tracker.id === excludeTrackerId) {
			continue;
		}
		const type = types.get(tracker.itemTypeId);
		if (type === undefined) {
			types.set(tracker.itemTypeId, { name: tracker.itemName, trackers: [tracker.name] });
		} else {
			type.trackers.push(tracker.name);
		}
	}
	return [...types].map(([id, type]) => ({ id, name: type.name, trackers: type.trackers }));
};

export type DraftIssue = "required" | "duplicate" | "no-options" | "rating-range";

const blank = (value: string) => value.trim().length === 0;
const nameKey = (value: string) => value.trim().toLocaleLowerCase();

export const fieldIssues = (fields: readonly TrackerField[]): Map<string, DraftIssue> => {
	const issues = new Map<string, DraftIssue>();
	const activeNames = new Map<string, number>();
	for (const field of fields) {
		if (!field.retired && !blank(field.name)) {
			activeNames.set(nameKey(field.name), (activeNames.get(nameKey(field.name)) ?? 0) + 1);
		}
	}
	for (const field of fields) {
		if (blank(field.name)) {
			issues.set(`field:${field.id}`, "required");
		} else if (!field.retired && (activeNames.get(nameKey(field.name)) ?? 0) > 1) {
			issues.set(`field:${field.id}`, "duplicate");
		}
		if (
			field.kind === "rating" &&
			(field.maximum === null ||
				!Number.isInteger(field.maximum) ||
				field.maximum < RATING_MINIMUM ||
				field.maximum > RATING_MAXIMUM)
		) {
			issues.set(`maximum:${field.id}`, "rating-range");
		}
		if (!hasOptions(field.kind)) {
			continue;
		}
		if (!field.retired && field.options.every((option) => option.retired)) {
			issues.set(`options:${field.id}`, "no-options");
		}
		const optionNames = new Map<string, number>();
		for (const option of field.options) {
			if (!option.retired && !blank(option.name)) {
				optionNames.set(nameKey(option.name), (optionNames.get(nameKey(option.name)) ?? 0) + 1);
			}
		}
		for (const option of field.options) {
			if (blank(option.name)) {
				issues.set(`option:${option.id}`, "required");
			} else if (!option.retired && (optionNames.get(nameKey(option.name)) ?? 0) > 1) {
				issues.set(`option:${option.id}`, "duplicate");
			}
		}
	}
	return issues;
};

export const draftIssues = (draft: TrackerDesign): ReadonlyMap<string, DraftIssue> => {
	const issues = fieldIssues(draft.fields);
	for (const key of ["name", "itemName", "entryName"] as const) {
		if (blank(draft[key])) {
			issues.set(key, "required");
		}
	}
	return issues;
};

export type TrackerChange =
	| { readonly kind: "archive" }
	| { readonly kind: "restore" }
	| { readonly kind: "map-shown" }
	| { readonly kind: "map-removed" }
	| { readonly name: string; readonly kind: "create" }
	| { readonly field: string; readonly kind: "hint-shown" }
	| { readonly field: string; readonly kind: "field-added" }
	| { readonly field: string; readonly kind: "hint-removed" }
	| { readonly field: string; readonly kind: "filter-shown" }
	| { readonly field: string; readonly kind: "filter-removed" }
	| { readonly field: string; readonly kind: "field-archived" }
	| { readonly field: string; readonly kind: "field-restored" }
	| { readonly to: string; readonly from: string; readonly kind: "renamed" }
	| { readonly to: string; readonly from: string; readonly kind: "item-renamed" }
	| { readonly to: string; readonly from: string; readonly kind: "entry-renamed" }
	| { readonly to: string; readonly from: string; readonly kind: "field-renamed" }
	| { readonly field: string; readonly option: string; readonly kind: "option-added" }
	| { readonly field: string; readonly maximum: number; readonly kind: "rating-scale" }
	| { readonly field: string; readonly option: string; readonly kind: "option-archived" }
	| { readonly field: string; readonly option: string; readonly kind: "option-restored" }
	| {
			readonly to: string;
			readonly from: string;
			readonly field: string;
			readonly kind: "option-renamed";
	  };

const renamed = <Kind extends string>(kind: Kind, from: string, to: string) =>
	from === to ? [] : [{ to, from, kind }];

const optionChanges = (
	field: string,
	before: readonly FieldOption[],
	after: readonly FieldOption[],
): TrackerChange[] =>
	after.flatMap((option): TrackerChange[] => {
		const previous = before.find(({ id }) => id === option.id);
		if (previous === undefined) {
			return [{ field, option: option.name, kind: "option-added" }];
		}
		const changes: TrackerChange[] =
			previous.name === option.name
				? []
				: [{ field, to: option.name, from: previous.name, kind: "option-renamed" }];
		if (previous.retired !== option.retired) {
			changes.push({
				field,
				option: option.name,
				kind: option.retired ? "option-archived" : "option-restored",
			});
		}
		return changes;
	});

export const trackerChanges = (
	original: null | TrackerDefinition,
	edit: TrackerEdit,
): readonly TrackerChange[] => {
	const { design } = edit;
	if (original === null) {
		return [{ kind: "create", name: design.name }];
	}
	const changes: TrackerChange[] = [
		...renamed("renamed", original.name, design.name),
		...renamed("item-renamed", original.itemName, design.itemName),
		...renamed("entry-renamed", original.entryName, design.entryName),
	];
	for (const field of design.fields) {
		const previous = original.fields.find(({ id }) => id === field.id);
		if (previous === undefined) {
			changes.push({ field: field.name, kind: "field-added" });
			continue;
		}
		changes.push(...renamed("field-renamed", previous.name, field.name));
		if (previous.retired !== field.retired) {
			changes.push({
				field: field.name,
				kind: field.retired ? "field-archived" : "field-restored",
			});
		}
		if (field.maximum !== null && previous.maximum !== field.maximum) {
			changes.push({ field: field.name, kind: "rating-scale", maximum: field.maximum });
		}
		changes.push(...optionChanges(field.name, previous.options, field.options));
	}
	if (original.hintFieldId !== design.hintFieldId) {
		const removed = original.fields.find(({ id }) => id === original.hintFieldId);
		const shown = design.fields.find(({ id }) => id === design.hintFieldId);
		if (removed !== undefined) {
			changes.push({
				kind: "hint-removed",
				field: design.fields.find(({ id }) => id === removed.id)?.name ?? removed.name,
			});
		}
		if (shown !== undefined) {
			changes.push({ field: shown.name, kind: "hint-shown" });
		}
	}
	if ((original.map ?? false) !== (design.map ?? false)) {
		changes.push({ kind: design.map === true ? "map-shown" : "map-removed" });
	}
	const previousFilter = original.revisitFieldId ?? null;
	const nextFilter = design.revisitFieldId ?? null;
	if (previousFilter !== nextFilter) {
		const removed = original.fields.find(({ id }) => id === previousFilter);
		const shown = design.fields.find(({ id }) => id === nextFilter);
		if (removed !== undefined) {
			changes.push({
				kind: "filter-removed",
				field: design.fields.find(({ id }) => id === removed.id)?.name ?? removed.name,
			});
		}
		if (shown !== undefined) {
			changes.push({ field: shown.name, kind: "filter-shown" });
		}
	}
	if (original.retired !== edit.retired) {
		changes.push({ kind: edit.retired ? "archive" : "restore" });
	}
	return changes;
};

export const sameDesign = (left: TrackerDesign, right: TrackerDesign) =>
	JSON.stringify(designOf(left)) === JSON.stringify(designOf(right));
