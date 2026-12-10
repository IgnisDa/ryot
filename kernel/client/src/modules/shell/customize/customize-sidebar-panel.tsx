import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, IconButton } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";

import { DemoProtectionMessage } from "#/modules/demo-protection";
import { CustomizePanel } from "#/modules/shell/customize/customize-panel";
import type { CustomizeSection } from "#/modules/shell/customize/customize-state";
import type { CustomizeDraftState } from "#/modules/shell/customize/use-customize-draft";

export function CustomizeSidebarPanel(props: {
	readonly onSave: () => void;
	readonly readOnly?: boolean;
	readonly onLeave: () => void;
	readonly customize: CustomizeDraftState;
	readonly initialSection?: undefined | CustomizeSection;
}) {
	const t = useT();
	const canSave = props.readOnly !== true && props.customize.isDirty && !props.customize.isSaving;
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex shrink-0 items-start gap-3 border-b border-border px-4 py-4">
				<div className="flex min-w-0 flex-1 flex-col gap-1">
					<h1 className="font-display text-body font-semibold text-text">
						{t(kernelMessage("client.shell.customize.title"))}
					</h1>
					<p className="text-label leading-5 text-text-muted">
						{t(kernelMessage("client.shell.customize.subtitle"))}
					</p>
				</div>
				<IconButton
					onClick={props.onLeave}
					label={t(kernelMessage("client.shell.customize.close-label"))}
				>
					<AppIcon name="x" size="lg" />
				</IconButton>
			</div>
			<CustomizePanel
				readOnly={props.readOnly}
				draft={props.customize.draft}
				onMove={props.customize.move}
				onToggle={props.customize.toggle}
				initialSection={props.initialSection}
			/>
			<div className="flex shrink-0 flex-col gap-2.5 border-t border-border p-3">
				{props.readOnly === true && <DemoProtectionMessage />}
				{props.customize.error !== null && (
					<p role="alert" className="text-label text-danger">
						{t(props.customize.error)}
					</p>
				)}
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
						disabled={!canSave}
						onClick={props.onSave}
						aria-label={t(kernelMessage("client.shell.customize.save-label"))}
					>
						{t(
							props.customize.isSaving
								? kernelMessage("common.status.saving")
								: kernelMessage("common.action.save-changes"),
						)}
					</Button>
				</div>
			</div>
		</div>
	);
}
