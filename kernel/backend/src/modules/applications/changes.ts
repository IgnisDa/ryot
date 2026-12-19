import type { SetupChange } from "@ryot-io/contract/modules/applications/changes";
import type { TemplateOrigin } from "@ryot-io/contract/modules/applications/templates";
import type { TrackerDefinition } from "@ryot-io/contract/modules/applications/trackers";
import type { DisplayText, Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";

export type SetupChangeRecord =
	| { readonly of: number; readonly kind: "revert" }
	| { readonly kind: "form"; readonly name: DisplayText }
	| { readonly kind: "created" | "settings" | "shortcuts" | "navigation" }
	| { readonly kind: "pin"; readonly pinned: boolean; readonly name: DisplayText }
	| {
			readonly id: string;
			readonly kind: "tracker";
			readonly revision: number;
			readonly name: DisplayText;
			readonly origin?: null | TemplateOrigin;
			readonly before: null | TrackerDefinition;
			readonly action: "create" | "change" | "archive" | "restore";
	  };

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
