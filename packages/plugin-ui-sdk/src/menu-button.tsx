import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { ReactElement, ReactNode, Ref } from "react";

import { IconButton } from "./button";
import { ChipTrigger } from "./chips";
import { AppIcon } from "./icon";
import { Menu, type MenuItem } from "./menu";
import { ScreenBarButton } from "./screen-frame";

type MenuButtonProps = {
	readonly label: Text;
	readonly icon?: ReactNode;
	readonly active?: boolean;
	readonly disabled?: boolean;
	readonly note?: Text | undefined;
	readonly align?: "end" | "start";
	/** `glass` sits on artwork; it styles only the inline trigger. */
	readonly tone?: "ghost" | "glass";
	readonly value?: Text | undefined;
	readonly matchTriggerWidth?: boolean;
	readonly triggerElement?: ReactElement;
	readonly items: ReadonlyArray<MenuItem>;
	readonly triggerRef?: Ref<null | HTMLButtonElement>;
	readonly trigger?: "bar" | "chip" | "inline" | "toolbar";
};

export function MenuButton(props: MenuButtonProps) {
	const t = useT();
	return (
		<Menu
			note={props.note}
			align={props.align}
			label={props.label}
			items={props.items}
			matchTriggerWidth={props.matchTriggerWidth}
			trigger={props.triggerElement ?? menuTrigger(t, props)}
		/>
	);
}

function menuTrigger(t: ReturnType<typeof useT>, { triggerRef, ...props }: MenuButtonProps) {
	if (props.trigger === "chip") {
		return (
			<ChipTrigger
				ref={triggerRef}
				icon={props.icon}
				disabled={props.disabled}
				active={props.active === true}
				aria-label={
					props.value === undefined
						? props.label
						: t(kernelMessage("ui.field-value", { label: props.label, value: props.value }))
				}
			>
				{props.value ?? props.label}
			</ChipTrigger>
		);
	}
	const icon = props.icon ?? (
		<AppIcon name="more-horizontal" size={props.trigger === "bar" ? "lg" : "md"} />
	);
	if (props.trigger === "bar") {
		return (
			<ScreenBarButton ref={triggerRef} label={props.label} disabled={props.disabled}>
				{icon}
			</ScreenBarButton>
		);
	}
	return (
		<IconButton
			ref={triggerRef}
			label={props.label}
			disabled={props.disabled}
			size={props.trigger === "toolbar" ? "md" : "sm"}
			tone={props.trigger === "toolbar" ? "filled" : (props.tone ?? "ghost")}
		>
			{icon}
		</IconButton>
	);
}
