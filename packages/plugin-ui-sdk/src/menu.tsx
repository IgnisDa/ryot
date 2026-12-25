import { Menu as BaseMenu } from "@base-ui/react/menu";
import type { Text } from "@ryot-io/i18n/text";
import clsx from "clsx";
import { type ReactElement, type ReactNode, useRef, useState } from "react";

import { AppIcon } from "./icon";
import { popupFadeClass } from "./popup-motion";
import { focusLeft, returnFocusTo } from "./return-focus";
import { ShortcutScopeContext, useOverlayScope } from "./shortcut";

export type MenuItem = {
	readonly key: string;
	readonly label: Text;
	readonly icon?: string;
	readonly title?: string;
	readonly checked?: boolean;
	readonly disabled?: boolean;
	readonly content?: ReactNode;
	readonly onSelect: () => void;
	readonly destructive?: boolean;
	readonly accessibleLabel?: Text;
};

export function Menu(props: {
	readonly label: Text;
	readonly trigger: ReactElement;
	readonly note?: Text | undefined;
	readonly items: ReadonlyArray<MenuItem>;
	readonly align?: "end" | "start" | undefined;
	readonly matchTriggerWidth?: boolean | undefined;
}) {
	const [open, setOpen] = useState(false);
	const popup = useRef<HTMLDivElement>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	const actions = useRef<BaseMenu.Root.Actions>(null);
	const overlay = useOverlayScope(open, () => actions.current?.close(), { popover: true });
	const checkedKey = props.items.find((item) => item.checked === true)?.key;
	const items = props.items.map((item) => {
		const itemProps = {
			label: item.label,
			title: item.title,
			onClick: item.onSelect,
			disabled: item.disabled,
			"aria-label": item.accessibleLabel,
			className: clsx(
				"flex min-h-8 w-full cursor-default items-center gap-2 rounded-sm px-2.5 py-1.5 text-left text-body outline-none data-highlighted:bg-hover data-disabled:text-text-muted pointer-coarse:min-h-11",
				item.destructive === true ? "text-danger" : "text-text",
			),
			children: item.content ?? (
				<>
					{item.icon === undefined ? null : (
						<AppIcon name={item.icon} className="shrink-0 text-text-muted" />
					)}
					<span className="min-w-0 flex-1 truncate">{item.label}</span>
					{item.checked === true && (
						<span aria-hidden="true" className="shrink-0 text-brand">
							<AppIcon size="sm" name="check" />
						</span>
					)}
				</>
			),
		};
		return item.checked === undefined ? (
			<BaseMenu.Item key={item.key} {...itemProps} />
		) : (
			<BaseMenu.RadioItem closeOnClick key={item.key} value={item.key} {...itemProps} />
		);
	});
	return (
		<BaseMenu.Root
			loopFocus
			open={open}
			modal={false}
			actionsRef={actions}
			onOpenChange={(next) => setOpen(next)}
		>
			<BaseMenu.Trigger ref={trigger} render={props.trigger} />
			<BaseMenu.Portal>
				<ShortcutScopeContext value={overlay.scope}>
					<BaseMenu.Positioner
						sideOffset={4}
						className="z-50"
						collisionPadding={8}
						align={props.align ?? "end"}
					>
						<BaseMenu.Popup
							ref={popup}
							aria-label={props.label}
							finalFocus={() => (focusLeft(popup) ? false : returnFocusTo(trigger))}
							className={clsx(
								popupFadeClass,
								"flex max-h-(--available-height) max-w-(--available-width) flex-col overflow-y-auto overscroll-contain rounded-lg border border-border bg-raised p-1 shadow-raised outline-none",
								props.matchTriggerWidth === true ? "w-(--anchor-width)" : "w-56",
							)}
						>
							{props.items.some((item) => item.checked !== undefined) ? (
								<BaseMenu.RadioGroup value={checkedKey ?? null}>{items}</BaseMenu.RadioGroup>
							) : (
								items
							)}
							{props.note !== undefined && (
								<p className="mt-1 border-t border-border px-2.5 pt-2 pb-1 text-label text-text-muted">
									{props.note}
								</p>
							)}
						</BaseMenu.Popup>
					</BaseMenu.Positioner>
				</ShortcutScopeContext>
			</BaseMenu.Portal>
		</BaseMenu.Root>
	);
}
