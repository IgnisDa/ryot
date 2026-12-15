import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, IconButton } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";

import { DemoProtectionMessage } from "#/modules/demo-protection";
import {
	NavigationEditorPanel,
	type NavigationEditorSection,
} from "#/modules/shell/navigation-editor/editor-panel";
import type { NavigationEditorState } from "#/modules/shell/navigation-editor/use-navigation-editor";

type EditorFrameProps = {
	readonly readOnly: boolean;
	readonly onSave: () => void;
	readonly onLeave: () => void;
	readonly onAddTracker: () => void;
	readonly editor: NavigationEditorState;
	readonly initialSection: undefined | NavigationEditorSection;
};

const canSave = (props: EditorFrameProps) =>
	!props.readOnly && props.editor.isDirty && !props.editor.isSaving;

export function NavigationEditorScreen(props: EditorFrameProps) {
	const t = useT();
	return (
		<div className="flex h-full min-h-0 flex-col bg-bg">
			<div className="shrink-0 border-b border-border bg-surface pt-[max(env(safe-area-inset-top),0px)]">
				<div className="relative flex h-13.5 items-center justify-between px-4">
					<Button
						variant="linkPlain"
						onClick={props.onLeave}
						aria-label={t(kernelMessage("client.shell.customize.cancel-label"))}
					>
						{t(kernelMessage("common.action.cancel"))}
					</Button>
					<h1 className="pointer-events-none absolute inset-x-0 text-center font-display text-heading font-semibold text-text">
						{t(kernelMessage("client.shell.customize.title"))}
					</h1>
					<Button
						variant="link"
						onClick={props.onSave}
						disabled={!canSave(props)}
						aria-label={t(kernelMessage("client.shell.customize.save-label"))}
					>
						{t(
							kernelMessage(props.editor.isSaving ? "common.status.saving" : "common.action.save"),
						)}
					</Button>
				</div>
			</div>
			{props.readOnly && (
				<div className="shrink-0 px-4 pt-3">
					<DemoProtectionMessage />
				</div>
			)}
			<NavigationEditorPanel
				editor={props.editor}
				readOnly={props.readOnly}
				onAddTracker={props.onAddTracker}
				initialSection={props.initialSection}
			/>
		</div>
	);
}

export function NavigationEditorSidebarPanel(props: EditorFrameProps) {
	const t = useT();
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3">
				<h1 className="min-w-0 flex-1 font-display text-body font-semibold text-text">
					{t(kernelMessage("client.shell.customize.title"))}
				</h1>
				<IconButton
					onClick={props.onLeave}
					label={t(kernelMessage("client.shell.customize.close-label"))}
				>
					<AppIcon name="x" size="lg" />
				</IconButton>
			</div>
			<NavigationEditorPanel
				editor={props.editor}
				readOnly={props.readOnly}
				onAddTracker={props.onAddTracker}
				initialSection={props.initialSection}
			/>
			<div className="flex shrink-0 flex-col gap-2.5 border-t border-border p-3">
				{props.readOnly && <DemoProtectionMessage />}
				<div className="flex justify-end gap-2">
					<Button
						type="button"
						variant="ghost"
						onClick={props.onLeave}
						aria-label={t(kernelMessage("client.shell.customize.cancel-label"))}
					>
						{t(kernelMessage("common.action.cancel"))}
					</Button>
					<Button
						type="button"
						onClick={props.onSave}
						disabled={!canSave(props)}
						aria-label={t(kernelMessage("client.shell.customize.save-label"))}
					>
						{t(
							props.editor.isSaving
								? kernelMessage("common.status.saving")
								: kernelMessage("common.action.save-changes"),
						)}
					</Button>
				</div>
			</div>
		</div>
	);
}
