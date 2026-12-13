import type { TrackerField } from "@ryot-io/contract/modules/applications/trackers";
import type { Formatters } from "@ryot-io/i18n/formatters";
import type { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Match } from "effect";

import type { FieldKind, TrackerChange } from "./draft";

export const fieldKindLabels: Record<FieldKind, Message> = {
	date: kernelMessage("client.trackers.kind.date"),
	text: kernelMessage("client.trackers.kind.text"),
	number: kernelMessage("client.trackers.kind.number"),
	rating: kernelMessage("client.trackers.kind.rating"),
	choice: kernelMessage("client.trackers.kind.choice"),
	boolean: kernelMessage("client.trackers.kind.boolean"),
	multiple: kernelMessage("client.trackers.kind.multiple"),
};

export const fieldKindIcons: Record<FieldKind, string> = {
	choice: "list",
	rating: "star",
	number: "ruler",
	boolean: "check",
	date: "calendar",
	multiple: "tags",
	text: "file-text",
};

export const fieldSummary = (field: TrackerField, formatters: Formatters): Message => {
	const choices = formatters
		.list({ type: field.kind === "choice" ? "disjunction" : "conjunction" })
		.format(field.options.flatMap((option) => (option.retired ? [] : [option.name])));
	if (field.kind === "choice") {
		return kernelMessage("client.trackers.preview.choice", { choices });
	}
	if (field.kind === "multiple") {
		return kernelMessage("client.trackers.preview.multiple", { choices });
	}
	if (field.kind === "rating" && field.maximum !== null) {
		return kernelMessage("client.trackers.preview.rating", { maximum: field.maximum });
	}
	return fieldKindLabels[field.kind];
};

export const changeIcon = (change: TrackerChange) =>
	Match.value(change.kind).pipe(
		Match.whenOr("create", "field-added", "option-added", () => "plus"),
		Match.whenOr("archive", "field-archived", "option-archived", () => "archive"),
		Match.whenOr("restore", "field-restored", "option-restored", () => "rotate-ccw"),
		Match.whenOr("hint-shown", "hint-removed", () => "history"),
		Match.when("rating-scale", () => "star"),
		Match.whenOr(
			"renamed",
			"item-renamed",
			"entry-renamed",
			"field-renamed",
			"option-renamed",
			() => "pencil",
		),
		Match.exhaustive,
	);

export const changeMessage = (change: TrackerChange): Message =>
	Match.value(change).pipe(
		Match.when({ kind: "create" }, ({ name }) =>
			kernelMessage("client.trackers.change.create", { name }),
		),
		Match.when({ kind: "archive" }, () => kernelMessage("client.trackers.change.archive")),
		Match.when({ kind: "restore" }, () => kernelMessage("client.trackers.change.restore")),
		Match.when({ kind: "renamed" }, ({ to, from }) =>
			kernelMessage("client.trackers.change.renamed", { to, from }),
		),
		Match.when({ kind: "item-renamed" }, ({ to, from }) =>
			kernelMessage("client.trackers.change.item-renamed", { to, from }),
		),
		Match.when({ kind: "entry-renamed" }, ({ to, from }) =>
			kernelMessage("client.trackers.change.entry-renamed", { to, from }),
		),
		Match.when({ kind: "field-added" }, ({ field }) =>
			kernelMessage("client.trackers.change.field-added", { field }),
		),
		Match.when({ kind: "field-renamed" }, ({ to, from }) =>
			kernelMessage("client.trackers.change.field-renamed", { to, from }),
		),
		Match.when({ kind: "field-archived" }, ({ field }) =>
			kernelMessage("client.trackers.change.field-archived", { field }),
		),
		Match.when({ kind: "field-restored" }, ({ field }) =>
			kernelMessage("client.trackers.change.field-restored", { field }),
		),
		Match.when({ kind: "rating-scale" }, ({ field, maximum }) =>
			kernelMessage("client.trackers.change.rating-scale", { field, maximum }),
		),
		Match.when({ kind: "option-added" }, ({ field, option }) =>
			kernelMessage("client.trackers.change.option-added", { field, option }),
		),
		Match.when({ kind: "option-renamed" }, ({ to, from, field }) =>
			kernelMessage("client.trackers.change.option-renamed", { to, from, field }),
		),
		Match.when({ kind: "option-archived" }, ({ field, option }) =>
			kernelMessage("client.trackers.change.option-archived", { field, option }),
		),
		Match.when({ kind: "option-restored" }, ({ field, option }) =>
			kernelMessage("client.trackers.change.option-restored", { field, option }),
		),
		Match.when({ kind: "hint-shown" }, ({ field }) =>
			kernelMessage("client.trackers.change.hint-shown", { field }),
		),
		Match.when({ kind: "hint-removed" }, ({ field }) =>
			kernelMessage("client.trackers.change.hint-removed", { field }),
		),
		Match.exhaustive,
	);
