import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Row, SwitchRow } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import { cloneElement, type ComponentProps, isValidElement, type ReactNode } from "react";

import type { CustomizeDraftItem } from "#/modules/shell/customize/customize-state";

export function CustomizeHomeRow() {
	const t = useT();
	return (
		<div className="flex h-14 items-center border-b border-border bg-raised pl-1">
			<span
				aria-hidden="true"
				className="flex size-10 shrink-0 items-center justify-center opacity-40"
			>
				<AppIcon size="lg" name="grip-vertical" className="text-text-subtle" />
			</span>
			<div className="min-w-0 flex-1">
				<Row
					title={t(kernelMessage("client.shell.overview"))}
					leading={<AppIcon name="grid" className="shrink-0 text-text" />}
					trailing={
						<span className="flex items-center gap-1.5 text-text-subtle">
							<AppIcon size="xs" name="lock" />
							<span className="text-label">
								{t(kernelMessage("client.shell.customize.always-shown"))}
							</span>
						</span>
					}
				/>
			</div>
		</div>
	);
}

export function CustomizeRow(props: {
	readonly isLast: boolean;
	readonly handle: ReactNode;
	readonly readOnly?: boolean;
	readonly item: CustomizeDraftItem;
	readonly toggleDisabled?: boolean;
	readonly onToggle: (slug: string) => void;
}) {
	const t = useT();
	const handle =
		props.readOnly === true && isValidElement<ComponentProps<"button">>(props.handle)
			? cloneElement(props.handle, { disabled: true })
			: props.handle;
	return (
		<div
			className={clsx(
				"flex h-14 items-center bg-raised pl-1",
				!props.isLast && "border-b border-border",
			)}
		>
			{handle}
			<div className="min-w-0 flex-1">
				<SwitchRow
					checked={!props.item.isHidden}
					onChange={() => props.onToggle(props.item.id)}
					disabled={props.readOnly === true || props.toggleDisabled}
					title={<span className="block truncate">{formatDisplayText(t, props.item.name)}</span>}
					leading={
						<AppIcon
							name={props.item.icon}
							className={clsx("shrink-0", props.item.isHidden ? "text-text-subtle" : "text-text")}
						/>
					}
				/>
			</div>
		</div>
	);
}
