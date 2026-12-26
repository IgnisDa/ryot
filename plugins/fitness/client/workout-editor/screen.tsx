import { useRyotViewport } from "@ryot-io/plugin-client-sdk/plugin";
import { PluginScreenFrame } from "@ryot-io/plugin-client-sdk/screen";

import { CompactBarActions, CompactDock, CompactEditor, WideEditor } from "./editor-layouts";
import { EditorNotices } from "./editor-notices";
import { EditorOverlays } from "./editor-overlays";
import { EditorStates } from "./editor-states";
import { hasDockTimers } from "./timers";
import { UndoRemoval } from "./undo-removal";
import { useEditorModel, type WorkoutEditorRequest } from "./use-editor-model";

export function WorkoutEditorScreen(props: WorkoutEditorRequest) {
	const { compact } = useRyotViewport();
	const editor = useEditorModel(props);
	const { clock, loaded, status, removal, editorRoot } = editor;
	const Editor = compact ? CompactEditor : WideEditor;
	return (
		<PluginScreenFrame
			hideTitle={loaded !== undefined}
			title={editor.heading.screenTitle}
			barActions={
				loaded !== undefined && compact ? (
					<CompactBarActions editor={editor} draft={loaded.draft} />
				) : undefined
			}
			floatingAction={
				loaded !== undefined &&
				compact &&
				(!status.live || hasDockTimers(loaded.draft, clock.now)) ? (
					<CompactDock editor={editor} draft={loaded.draft} />
				) : undefined
			}
		>
			{loaded === undefined ? (
				<div ref={editorRoot} className="mx-auto grid w-full max-w-3xl gap-4 pb-16">
					<EditorNotices editor={editor} />
					<EditorStates editor={editor} />
				</div>
			) : (
				<Editor {...loaded} editor={editor} />
			)}
			{editor.active ? (
				<UndoRemoval onUndo={removal.undo} removed={removal.removed} onDismiss={removal.dismiss} />
			) : null}
			{editor.active ? <EditorOverlays editor={editor} /> : null}
		</PluginScreenFrame>
	);
}
