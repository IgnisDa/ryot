import { useDisplayText } from "@ryot-io/plugin-client-sdk/react";
import { useState } from "react";

import type { WorkoutEditorDraft } from "../../shared/workout-editor-draft";
import { useFitnessMessageBuilder } from "../messages";
import { isTemplateDraft } from "./draft-ops";
import type { SavedEntityId } from "./use-editor-actions";

const draftHeading = (draft: WorkoutEditorDraft) => ({
	name: draft.name.trim(),
	template: isTemplateDraft(draft),
});

/** What the screen is called, which a save keeps after it clears the draft. */
export function useEditorHeading(
	draft: undefined | WorkoutEditorDraft,
	saved: undefined | SavedEntityId,
) {
	const displayText = useDisplayText();
	const stamped = useFitnessMessageBuilder();
	const shown = draft === undefined ? undefined : draftHeading(draft);
	const [savedHeading, setSavedHeading] = useState(shown);
	if (
		shown !== undefined &&
		(shown.name !== savedHeading?.name || shown.template !== savedHeading.template)
	) {
		setSavedHeading(shown);
	}
	const heading = shown ?? (saved === undefined ? undefined : savedHeading);
	const screenTitle =
		heading === undefined || heading.name === ""
			? stamped("client.editor.screen-title")
			: heading.name;
	return { screenTitle, title: displayText(screenTitle), template: heading?.template === true };
}
