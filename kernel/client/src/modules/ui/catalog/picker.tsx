import { useFormatters, useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { EmptyState, StatusMessage, TextField } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import { useState } from "react";

import {
	availableCatalogEntries,
	type CatalogEntry,
	groupCatalogEntries,
} from "#/modules/ui/catalog/selection";
import { LoadErrorState } from "#/modules/ui/load-error-state";

export type CatalogPickerState<Source> =
	| { readonly status: "empty" }
	| { readonly status: "failed" }
	| { readonly status: "loading" }
	| { readonly status: "ready"; readonly sources: readonly Source[] };

type CatalogPickerCopy = {
	readonly emptyTitle: Text;
	readonly errorTitle: Text;
	readonly errorDetail: Text;
	readonly searchLabel: Text;
	readonly loadingDetail: Text;
	readonly emptyDetail?: Text | undefined;
};

export function CatalogPicker<Source>(props: {
	readonly copy: CatalogPickerCopy;
	readonly onChoose: (key: string) => void;
	readonly state: CatalogPickerState<Source>;
	readonly onRetry?: undefined | (() => void);
	readonly toEntry: (source: Source) => CatalogEntry;
	readonly chooseLabel: (entry: CatalogEntry) => string;
}) {
	const t = useT();
	const formatters = useFormatters();
	const [query, setQuery] = useState("");

	if (props.state.status === "loading") {
		return (
			<StatusMessage tone="pending" className="py-12 text-center text-body">
				{props.copy.loadingDetail}
			</StatusMessage>
		);
	}
	if (props.state.status === "failed") {
		return (
			<LoadErrorState
				onRetry={props.onRetry}
				title={props.copy.errorTitle}
				detail={props.copy.errorDetail}
			/>
		);
	}
	if (props.state.status === "empty") {
		return (
			<EmptyState
				title={props.copy.emptyTitle}
				description={props.copy.emptyDetail}
				icon={<AppIcon size="lg" name="inbox" />}
			/>
		);
	}

	const groups = groupCatalogEntries(
		props.state.sources,
		query,
		props.toEntry,
		formatters.compareText,
	);
	const available = availableCatalogEntries(groups);
	const chooseOnly = () => {
		const only = available.length === 1 ? available.at(0) : undefined;
		if (only !== undefined) {
			props.onChoose(only.key);
		}
	};

	return (
		<div className="flex flex-col gap-4">
			<form
				role="search"
				onSubmit={(event) => {
					event.preventDefault();
					chooseOnly();
				}}
			>
				<TextField
					type="search"
					value={query}
					density="compact"
					autoComplete="off"
					className="w-full"
					aria-label={props.copy.searchLabel}
					placeholder={props.copy.searchLabel}
					onChange={(event) => setQuery(event.currentTarget.value)}
				/>
			</form>
			{groups.length === 0 ? (
				<EmptyState
					icon={<AppIcon size="lg" name="search-x" />}
					title={t(kernelMessage("client.ui.catalog.no-match-title"))}
					description={t(kernelMessage("client.ui.catalog.no-match-detail"))}
				/>
			) : (
				groups.map((group) => (
					<div key={group.key} className="flex flex-col gap-1.5">
						<span className="text-label font-semibold text-text-muted">{group.heading}</span>
						<div>
							{group.entries.map((entry, index) => (
								<CatalogOption
									entry={entry}
									key={entry.key}
									isFirst={index === 0}
									chooseLabel={props.chooseLabel}
									onChoose={() => props.onChoose(entry.key)}
								/>
							))}
						</div>
					</div>
				))
			)}
		</div>
	);
}

function CatalogOption(props: {
	readonly isFirst: boolean;
	readonly entry: CatalogEntry;
	readonly onChoose: () => void;
	readonly chooseLabel: (entry: CatalogEntry) => string;
}) {
	return (
		<button
			type="button"
			onClick={props.onChoose}
			disabled={!props.entry.isAvailable}
			aria-label={props.chooseLabel(props.entry)}
			className={clsx(
				"flex w-full items-center gap-3 border-b border-border py-3 text-left",
				props.isFirst && "border-t",
				!props.entry.isAvailable && "opacity-70",
			)}
		>
			<span className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="truncate text-body font-medium text-text">{props.entry.name}</span>
				<span className="line-clamp-2 text-label text-text-muted">{props.entry.description}</span>
				{props.entry.requirement === undefined ? null : (
					<span className="text-label text-danger">{props.entry.requirement}</span>
				)}
			</span>
			{props.entry.kind === undefined ? null : (
				<span className="shrink-0 text-label text-text-subtle">{props.entry.kind}</span>
			)}
			{props.entry.isAvailable ? (
				<AppIcon name="chevron-right" className="shrink-0 text-text-subtle" />
			) : null}
		</button>
	);
}
