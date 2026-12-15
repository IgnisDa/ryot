import type { SetupChange } from "@ryot-io/contract/modules/applications/changes";
import { TemplateOrigin } from "@ryot-io/contract/modules/applications/templates";
import { TrackerDefinition } from "@ryot-io/contract/modules/applications/trackers";
import { strictStruct } from "@ryot-io/contract/schema/utils";
import { DisplayText, type Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Schema } from "effect";

const SetupChangeRecord = Schema.Union([
	strictStruct({ kind: Schema.Literals(["created", "settings", "navigation", "shortcuts"]) }),
	strictStruct({ of: Schema.Int, kind: Schema.Literal("revert") }),
	strictStruct({ name: DisplayText, pinned: Schema.Boolean, kind: Schema.Literal("pin") }),
	strictStruct({ name: DisplayText, kind: Schema.Literal("form") }),
	strictStruct({
		key: Schema.String,
		name: Schema.String,
		scope: Schema.String,
		kind: Schema.Literal("fields"),
		ids: Schema.Array(Schema.String),
	}),
	strictStruct({
		id: Schema.String,
		name: Schema.String,
		revision: Schema.Int,
		kind: Schema.Literal("tracker"),
		before: Schema.NullOr(TrackerDefinition),
		origin: Schema.optionalKey(Schema.NullOr(TemplateOrigin)),
		action: Schema.Literals(["create", "change", "archive", "restore"]),
	}),
]);
export type SetupChangeRecord = typeof SetupChangeRecord.Type;

export const setupChange = (
	applicationId: string,
	revision: number,
	record: SetupChangeRecord,
): null | SetupChange => {
	if (record.kind === "revert" || record.kind === "created" || record.kind === "settings") {
		return null;
	}
	let description: Message;
	switch (record.kind) {
		case "pin":
			description = kernelMessage("setup-change.pin", {
				name: record.name,
				action: record.pinned ? "pin" : "unpin",
			});
			break;
		case "form":
			description = kernelMessage("setup-change.form", { name: record.name });
			break;
		case "fields":
			description = kernelMessage("setup-change.fields", { name: record.name });
			break;
		case "tracker":
			description = kernelMessage("setup-change.tracker", {
				name: record.name,
				action: record.action,
			});
			break;
		case "shortcuts":
			description = kernelMessage("setup-change.shortcuts");
			break;
		case "navigation":
			description = kernelMessage("setup-change.navigation");
			break;
	}
	return { revision, description, applicationId };
};
