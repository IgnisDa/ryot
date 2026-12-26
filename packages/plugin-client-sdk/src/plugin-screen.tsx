import type { EntityBrowserLayout } from "@ryot-io/contract/modules/saved-views/schemas";
import type { Formatters } from "@ryot-io/i18n/formatters";
import type { DisplayText, Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	Button,
	MenuButton,
	type MenuItem,
	ScreenBarButton,
	ScreenFrame,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Match } from "effect";
import { type ComponentProps, type ReactNode, type Ref, useRef } from "react";
import { createPortal } from "react-dom";

import { activeFiltersMessage, ViewFiltersSheet } from "./filters";
import { useDisplayText } from "./i18n/messages";
import {
	usePageShortcut,
	usePluginChrome,
	usePluginScreenSurface,
	usePluginTitle,
} from "./navigation/routing";

type ViewOptions = {
	readonly open: boolean;
	readonly content: ReactNode;
	readonly compactTitle: Text;
	readonly activeCount: number;
	readonly onOpenChange: (open: boolean) => void;
};

type PluginScreenFrameProps = {
	readonly meta?: ReactNode;
	readonly backLabel?: Text;
	readonly menuLabel?: Text;
	readonly titleIcon?: string;
	readonly children: ReactNode;
	readonly actions?: ReactNode;
	readonly searchRow?: ReactNode;
	readonly barActions?: ReactNode;
	/** A message from the document's own catalogs or user-authored text; the host shows it too. */
	readonly title: null | DisplayText;
	readonly primaryAction?: ReactNode;
	readonly floatingAction?: ReactNode;
	readonly hideTitle?: boolean | undefined;
	readonly viewOptions?: undefined | ViewOptions;
	readonly menuActions?: ReadonlyArray<MenuItem>;
	readonly hero?: ComponentProps<typeof ScreenFrame>["hero"];
	readonly width?: ComponentProps<typeof ScreenFrame>["width"];
};

export function PluginScreenFrame({
	meta,
	hero,
	title,
	width,
	actions,
	children,
	backLabel,
	menuLabel,
	hideTitle,
	searchRow,
	titleIcon,
	barActions,
	menuActions,
	viewOptions,
	primaryAction,
	floatingAction,
}: PluginScreenFrameProps) {
	const t = useT();
	const displayText = useDisplayText();
	const chrome = usePluginChrome();
	const optionsTrigger = useRef<HTMLButtonElement>(null);
	const { floatingRoot, scrollRootRef } = usePluginScreenSurface();
	const leading = Match.value(chrome.leading).pipe(
		Match.when("back", () => (
			<ScreenBarButton
				onClick={chrome.back}
				label={backLabel ?? t(kernelMessage("sdk.screen.go-back"))}
			>
				<AppIcon size="lg" name="chevron-left" />
			</ScreenBarButton>
		)),
		Match.when("drawer", () => (
			<ScreenBarButton
				onClick={chrome.openDrawer}
				label={menuLabel ?? t(kernelMessage("sdk.screen.open-navigation"))}
			>
				<AppIcon size="lg" name="menu" />
			</ScreenBarButton>
		)),
		Match.when("none", () => null),
		Match.exhaustive,
	);
	usePluginTitle(title);
	const openOptions = () => viewOptions?.onOpenChange(true);
	const moreActions =
		menuActions === undefined || menuActions.length === 0
			? undefined
			: (trigger: "bar" | "toolbar") => (
					<MenuButton
						trigger={trigger}
						items={menuActions}
						label={t(kernelMessage("sdk.screen.more-actions"))}
					/>
				);
	const toolbar =
		actions === undefined &&
		viewOptions === undefined &&
		moreActions === undefined &&
		primaryAction === undefined ? undefined : (
			<div className="flex grow flex-wrap items-center justify-end gap-2">
				{actions}
				{viewOptions && (
					<ViewFiltersButton
						ref={optionsTrigger}
						onClick={openOptions}
						activeCount={viewOptions.activeCount}
					/>
				)}
				{primaryAction}
				{moreActions?.("toolbar")}
			</div>
		);

	return (
		<>
			<ScreenFrame
				meta={meta}
				hero={hero}
				width={width}
				leading={leading}
				actions={toolbar}
				hideTitle={hideTitle}
				searchRow={searchRow}
				titleIcon={titleIcon}
				compact={chrome.compact}
				scrollRootRef={scrollRootRef}
				safeAreaTop={chrome.safeAreaTop}
				title={title === null ? null : displayText(title)}
				barActions={
					<>
						{barActions}
						{viewOptions && (
							<ScreenBarButton
								ref={optionsTrigger}
								onClick={openOptions}
								label={t(
									kernelMessage("sdk.screen.options-button", {
										title: viewOptions.compactTitle,
										active: t(activeFiltersMessage(viewOptions.activeCount)),
									}),
								)}
							>
								<AppIcon size="lg" name="sliders-horizontal" />
							</ScreenBarButton>
						)}
						{moreActions?.("bar")}
					</>
				}
			>
				<main>{children}</main>
			</ScreenFrame>
			{viewOptions?.open && (
				<ViewFiltersSheet
					compact={chrome.compact}
					triggerRef={optionsTrigger}
					onClose={() => viewOptions.onOpenChange(false)}
					title={chrome.compact ? viewOptions.compactTitle : t(kernelMessage("sdk.filters.title"))}
				>
					{viewOptions.content}
				</ViewFiltersSheet>
			)}
			{floatingAction !== undefined &&
				floatingRoot !== null &&
				createPortal(floatingAction, floatingRoot)}
		</>
	);
}

export const viewLayoutOptions = [
	{
		value: "grid",
		content: <AppIcon name="grid" />,
		label: kernelMessage("sdk.screen.layout", { layout: "grid" }),
	},
	{
		value: "list",
		content: <AppIcon name="list" />,
		label: kernelMessage("sdk.screen.layout", { layout: "list" }),
	},
	{
		value: "table",
		content: <AppIcon name="table" />,
		label: kernelMessage("sdk.screen.layout", { layout: "table" }),
	},
] as const satisfies readonly {
	readonly label: Message;
	readonly content: ReactNode;
	readonly value: EntityBrowserLayout;
}[];

/** The layout the page's address asks for, when the view offers it. */
export const chosenViewLayout = (
	pageSearch: string,
	layouts: readonly EntityBrowserLayout[],
	defaultLayout: EntityBrowserLayout,
) => {
	const requested = new URLSearchParams(pageSearch).get("layout");
	return layouts.find((layout) => layout === requested) ?? defaultLayout;
};

export const normalizeViewSearch = (search: string) =>
	search
		.trim()
		.split(/[\s_-]+/)
		.filter(Boolean)
		.join(" ");

/** `noun` names the items for a count, such as a plural-aware catalog message. */
export const viewResultLabel = (
	t: (message: Message) => Text,
	formatters: Formatters,
	input: {
		readonly loaded: number;
		readonly hasMore: boolean;
		/** Whether a search or filter chose these items. */
		readonly narrowed: boolean;
		readonly total: number | undefined;
		readonly noun?: undefined | ((count: number) => string);
	},
) => {
	const kind = input.narrowed ? "results" : "items";
	const noun =
		input.noun ?? ((count: number) => t(kernelMessage("sdk.browser.result-noun", { kind, count })));
	const number = formatters.number();
	const counting = input.hasMore && input.total === undefined;
	const count = input.hasMore ? (input.total ?? input.loaded) : input.loaded;
	return t(
		kernelMessage("sdk.browser.result-count", {
			count: number.format(count),
			state: counting ? "more" : "exact",
			noun: noun(count + (counting ? 1 : 0)),
		}),
	);
};

function ViewFiltersButton({
	ref,
	onClick,
	activeCount,
}: {
	readonly onClick: () => void;
	readonly activeCount: number;
	readonly ref: Ref<HTMLButtonElement>;
}) {
	const t = useT();
	usePageShortcut("F", onClick);

	return (
		<Button
			ref={ref}
			shortcut="F"
			onClick={onClick}
			variant="secondary"
			aria-label={t(
				kernelMessage("sdk.screen.options-button", {
					title: t(kernelMessage("sdk.filters.title")),
					active: t(activeFiltersMessage(activeCount)),
				}),
			)}
		>
			<AppIcon name="sliders-horizontal" className="text-text-muted" />
			{t(kernelMessage("sdk.filters.title"))}
		</Button>
	);
}
