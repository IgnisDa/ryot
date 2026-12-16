import type { AssetLocator, ManagedAssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import { HttpUrl } from "@ryot-io/contract/schema/utils";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { ManagedAssetProvider, useAssetUrl } from "@ryot-io/plugin-client-sdk/react";
import {
	ActionSearch,
	ActionSearchInput,
	ActionSearchResults,
	Button,
	ChipButton,
	ChipRadioGroup,
	Modal,
	ModalClose,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { EntityArtWell } from "@ryot-io/plugin-ui-sdk/sync";
import clsx from "clsx";
import { Schema } from "effect";
import { useMemo, useRef } from "react";

import { ASSISTANT_NAME } from "#/modules/assistant/presentation";
import { AssistantSprite } from "#/modules/assistant/sprite";
import {
	type CommandOption,
	type CommandResults,
	selectableOptions,
} from "#/modules/command-center/model";

type CommandCenterDialogProps = {
	readonly query: string;
	readonly stale: boolean;
	readonly open?: boolean;
	readonly pending: boolean;
	readonly onClose: () => void;
	readonly onRetry: () => void;
	readonly onClosed?: () => void;
	readonly results: CommandResults;
	readonly failed: readonly string[];
	readonly onAdd?: undefined | (() => void);
	readonly onQueryChange: (query: string) => void;
	readonly onFilterChange: (filter: string) => void;
	readonly onSelect: (option: CommandOption) => void;
	readonly ask: undefined | { readonly text: string; readonly onAsk: () => void };
	readonly everywhere?:
		undefined | { readonly active: boolean; readonly onChange: (active: boolean) => void };
};

const ASK_ID = "ask";
const EVERYWHERE_ID = "everywhere";
const ACTIONS_KEY = "actions";

const isHttpUrl = Schema.is(HttpUrl);

const displayableImage = (image: null | AssetLocator) =>
	image === null || (image.type === "remote" && !isHttpUrl(image.url)) ? undefined : image;

function OptionArt(props: { readonly label: string; readonly image: null | AssetLocator }) {
	const url = useAssetUrl(displayableImage(props.image));
	return (
		<EntityArtWell
			url={url}
			state="absent"
			monogram={props.label}
			referrerPolicy="no-referrer"
			className="h-9 w-6.5 shrink-0 rounded-sm text-label"
		/>
	);
}

function OptionContent(props: { readonly option: CommandOption }) {
	return (
		<>
			{props.option.art === undefined ? (
				<AppIcon name={props.option.icon} className="shrink-0 text-text-muted" />
			) : (
				<OptionArt label={props.option.label} image={props.option.art.image} />
			)}
			<span className="min-w-0 flex-1 truncate text-body text-text">{props.option.label}</span>
			{props.option.description !== undefined && (
				<span className="max-w-1/2 shrink-0 truncate text-micro text-text-muted">
					{props.option.description}
				</span>
			)}
			{props.option.tag !== undefined && (
				<span className="max-w-32 shrink-0 truncate rounded-pill border border-border px-1.5 text-micro text-text-muted">
					{props.option.tag}
				</span>
			)}
		</>
	);
}

const managedImages = (options: readonly CommandOption[]) =>
	options.flatMap(({ art }): readonly ManagedAssetLocator[] =>
		art?.image === null || art === undefined || art.image.type === "remote" ? [] : [art.image],
	);

export function CommandCenterDialog(props: CommandCenterDialogProps) {
	const t = useT();
	const formatters = useFormatters();
	const inputRef = useRef<HTMLInputElement>(null);
	const { empty, filter, groups, filters } = props.results;
	const options = selectableOptions(groups);
	const assets = useMemo(() => managedImages(options), [options]);
	const trimmed = props.query.trim();
	const actionGroups = groups.map((group) => ({
		key: group.key,
		label: group.heading,
		count: group.count === undefined ? undefined : formatters.number().format(group.count),
		items: group.options.map((option) => ({
			key: option.id,
			label: option.label,
			onSelect: () => props.onSelect(option),
			content: <OptionContent option={option} />,
		})),
	}));
	if (props.onAdd) {
		const label = t(
			trimmed
				? kernelMessage("client.command-center.search-providers", { query: trimmed })
				: kernelMessage("client.provider-add.modal.title"),
		);
		const actions = {
			key: ACTIONS_KEY,
			count: undefined,
			label: t(kernelMessage("client.command-center.actions")),
			items: [
				{
					label,
					key: "add",
					onSelect: props.onAdd,
					content: (
						<>
							<AppIcon name="plus" />
							<span className="min-w-0 flex-1 truncate">{label}</span>
							<AppIcon name="chevron-right" />
						</>
					),
				},
			],
		};
		const index = actionGroups.findIndex((group) => group.key === "go-to");
		actionGroups.splice(index === -1 ? actionGroups.length : index, 0, actions);
	}
	const everywhere = props.everywhere;
	if (everywhere !== undefined && !everywhere.active) {
		const label = t(kernelMessage("client.command-center.search-everywhere", { query: trimmed }));
		const item = {
			label,
			key: EVERYWHERE_ID,
			onSelect: () => everywhere.onChange(true),
			content: (
				<>
					<AppIcon name="globe" className="shrink-0 text-text-muted" />
					<span className="min-w-0 flex-1 truncate text-body text-text">{label}</span>
				</>
			),
		};
		const actions = actionGroups.findIndex(({ key }) => key === ACTIONS_KEY);
		if (actions === -1) {
			actionGroups.push({
				items: [item],
				count: undefined,
				key: ACTIONS_KEY,
				label: t(kernelMessage("client.command-center.actions")),
			});
		} else {
			const group = actionGroups[actions];
			actionGroups[actions] = { ...group, items: [...group.items, item] };
		}
	}
	if (props.ask !== undefined) {
		const ask = t(
			kernelMessage("client.command-center.ask-text", {
				name: ASSISTANT_NAME,
				text: props.ask.text,
			}),
		);
		actionGroups.push({
			key: ASK_ID,
			count: undefined,
			label: t(kernelMessage("client.command-center.ask-heading")),
			items: [
				{
					label: ask,
					key: ASK_ID,
					onSelect: props.ask.onAsk,
					content: (
						<>
							<AssistantSprite mood="idle" className="w-6" />
							<span className="min-w-0 flex-1 truncate text-body text-text">{ask}</span>
						</>
					),
				},
			],
		});
	}

	return (
		<Modal
			onClose={props.onClose}
			onClosed={props.onClosed}
			open={props.open ?? true}
			initialFocusRef={inputRef}
			label={t(kernelMessage("client.command-center.label"))}
			containerClassName="items-start justify-center p-4 pt-[12vh]"
			className="flex h-[min(30rem,76vh)] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-raised"
		>
			<ActionSearch
				query={props.query}
				groups={actionGroups}
				onQueryChange={props.onQueryChange}
				autoHighlight={options.length > 0 || props.onAdd !== undefined}
			>
				<div className="relative flex items-center gap-2.5 border-b border-border px-4">
					<AppIcon name="search" className="text-text-muted" />
					<ActionSearchInput
						ref={inputRef}
						busy={props.pending}
						label={t(kernelMessage("client.command-center.search-label"))}
						placeholder={t(kernelMessage("client.command-center.search-placeholder"))}
					/>
					{everywhere !== undefined && (
						<ChipButton
							pressed={everywhere.active}
							icon={<AppIcon name="globe" />}
							onClick={() => {
								everywhere.onChange(!everywhere.active);
								inputRef.current?.focus();
							}}
						>
							{t(kernelMessage("client.command-center.everywhere"))}
						</ChipButton>
					)}
					<ModalClose label={t(kernelMessage("client.command-center.close"))} />
					<div
						aria-hidden="true"
						className={clsx(
							"pointer-events-none absolute inset-x-0 -bottom-px h-0.5 overflow-hidden transition-opacity motion-reduce:transition-none",
							props.pending ? "opacity-100 delay-150" : "opacity-0",
						)}
					>
						<div className="h-full w-full animate-sync-sweep bg-linear-to-r from-transparent via-accent to-transparent motion-reduce:animate-none" />
					</div>
				</div>
				{filters.length > 1 && (
					<ChipRadioGroup
						value={filter}
						overflow="scroll"
						className="shrink-0 px-3 pt-2.5 pb-0.5"
						label={t(kernelMessage("client.command-center.filter-label"))}
						onChange={(key) => {
							props.onFilterChange(key);
							inputRef.current?.focus();
						}}
						options={filters.map(({ key, label, count }) => ({
							value: key,
							label:
								count === undefined
									? label
									: t(kernelMessage("ui.multi-select.chip-count", { label, count })),
						}))}
					/>
				)}
				<ManagedAssetProvider assets={assets}>
					<div
						className={clsx(
							"min-h-0 flex-1 overflow-y-auto p-2 transition-opacity motion-reduce:transition-none",
							props.stale && "opacity-50 delay-150",
						)}
					>
						{empty && !props.pending && (
							<p role="status" className="px-2.5 py-6 text-center text-body text-text-muted">
								{t(kernelMessage("client.command-center.no-matches", { query: trimmed }))}
							</p>
						)}
						{props.failed.length > 0 && !props.pending && (
							<div className="flex items-center gap-2 px-2.5 py-1.5">
								<span className="min-w-0 flex-1 text-label text-text-muted">
									{t(
										kernelMessage("client.command-center.search-failed", {
											sources: formatters.list().format(props.failed),
										}),
									)}
								</span>
								<Button variant="linkPlain" className="underline" onClick={props.onRetry}>
									{t(kernelMessage("common.action.try-again"))}
								</Button>
							</div>
						)}
						<ActionSearchResults label={t(kernelMessage("client.command-center.results"))} />
					</div>
				</ManagedAssetProvider>
			</ActionSearch>
		</Modal>
	);
}
