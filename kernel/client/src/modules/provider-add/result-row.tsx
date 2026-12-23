import type { EntityArtworkShape } from "@ryot-io/contract/modules/plugins/manifest";
import type { EntityId } from "@ryot-io/contract/schema/brands";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, Spinner } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { EntityArtWell } from "@ryot-io/plugin-ui-sdk/sync";
import { Link } from "@tanstack/react-router";
import clsx from "clsx";
import { Match } from "effect";
import { useState } from "react";

import type { ProviderEntityImportEntry } from "#/modules/provider-add/import-controller";
import { describeProviderSearchResultItem } from "#/modules/provider-add/result-display";
import type { ProviderSearchResultItem } from "#/modules/provider-add/search-controller";

const ARTWORK_WIDTHS: Record<EntityArtworkShape, string> = {
	wide: "w-28",
	square: "w-16",
	portrait: "w-11",
};

export function ProviderSearchResultRow(props: {
	readonly item: ProviderSearchResultItem;
	readonly entry: ProviderEntityImportEntry;
	readonly linkedEntityId: EntityId | undefined;
	readonly entryEventLabel?: Message | undefined;
	readonly artworkShape: null | EntityArtworkShape;
	readonly onAdd: (withEntryEvent: boolean) => void;
}) {
	const t = useT();
	const display = describeProviderSearchResultItem(props.item, t);
	const [withEntryEvent, setWithEntryEvent] = useState(false);
	const add = (next: boolean) => {
		setWithEntryEvent(next);
		props.onAdd(next);
	};
	const pending =
		props.linkedEntityId === undefined &&
		(props.entry.status === "queued" || props.entry.status === "importing");
	return (
		<div
			aria-busy={pending || undefined}
			className="flex items-center gap-3 rounded-lg bg-surface-2 px-3 py-2.5 md:bg-transparent"
		>
			<EntityArtWell
				state="absent"
				url={display.imageUrl}
				monogram={display.title}
				className={clsx(
					"h-16 shrink-0 rounded-md",
					ARTWORK_WIDTHS[props.artworkShape ?? "portrait"],
				)}
			/>
			<div className="flex min-w-0 flex-1 flex-col gap-2 md:flex-row md:items-center md:gap-3">
				<div className="grid min-w-0 gap-0.5 md:flex-1">
					<p className="line-clamp-2 text-body font-medium text-text">{display.title}</p>
					{display.metaText === undefined ? null : (
						<p className="truncate text-label text-text-muted">{display.metaText}</p>
					)}
					{props.entry.status === "failed" ? (
						<p className="text-label text-text-muted">{t(props.entry.message)}</p>
					) : null}
				</div>
				<div className="self-end md:self-auto">
					<ResultAction
						onAdd={add}
						entry={props.entry}
						title={display.title}
						withEntryEvent={withEntryEvent}
						linkedEntityId={props.linkedEntityId}
						entryEventLabel={props.entryEventLabel}
					/>
				</div>
			</div>
		</div>
	);
}

function InLibraryLink(props: { readonly title: string; readonly entityId: EntityId }) {
	const t = useT();
	return (
		<Link
			to="/e/$entityId"
			params={{ entityId: props.entityId }}
			className="flex items-center gap-1.5"
			aria-label={t(kernelMessage("client.provider-add.row.open", { title: props.title }))}
		>
			<AppIcon size="sm" name="check" className="text-text-muted" />
			<span className="text-label text-text-muted">
				{t(kernelMessage("client.provider-add.row.added"))}
			</span>
		</Link>
	);
}

function ResultAction(props: {
	readonly title: string;
	readonly withEntryEvent: boolean;
	readonly entry: ProviderEntityImportEntry;
	readonly entryEventLabel: Message | undefined;
	readonly linkedEntityId: EntityId | undefined;
	readonly onAdd: (withEntryEvent: boolean) => void;
}) {
	const t = useT();
	if (props.linkedEntityId !== undefined) {
		return <InLibraryLink title={props.title} entityId={props.linkedEntityId} />;
	}
	if (props.entry.status === "queued" || props.entry.status === "importing") {
		const importing = props.entry.status === "importing";
		return (
			<span
				role="status"
				className="inline-flex h-7 shrink-0 items-center gap-1.5 px-1 text-label whitespace-nowrap text-text-muted"
				aria-label={t(
					kernelMessage("client.provider-add.row.progress-label", {
						title: props.title,
						state: importing ? "importing" : "queued",
					}),
				)}
			>
				{importing ? <Spinner className="size-3.5" /> : <AppIcon size="sm" name="clock" />}
				{t(
					importing
						? kernelMessage("client.provider-add.row.adding")
						: kernelMessage("client.provider-add.row.queued"),
				)}
			</span>
		);
	}
	return Match.value(props.entry).pipe(
		Match.when({ status: "imported" }, (entry) => (
			<InLibraryLink title={props.title} entityId={entry.entityId} />
		)),
		Match.when({ status: "failed" }, () => (
			<Button
				variant="link"
				className="shrink-0"
				onClick={() => props.onAdd(props.withEntryEvent)}
				aria-label={t(kernelMessage("client.provider-add.row.retry-label", { title: props.title }))}
			>
				{t(kernelMessage("common.action.try-again"))}
			</Button>
		)),
		Match.when({ status: "idle" }, () => (
			<div className="flex shrink-0 items-center gap-1.5">
				{props.entryEventLabel === undefined ? null : (
					<Button
						size="sm"
						type="button"
						variant="ghost"
						onClick={() => props.onAdd(true)}
						className="shrink-0 whitespace-nowrap"
						aria-label={t(
							kernelMessage("client.provider-add.row.event-label", {
								title: props.title,
								action: props.entryEventLabel,
							}),
						)}
					>
						{t(props.entryEventLabel)}
					</Button>
				)}
				<button
					type="button"
					onClick={() => props.onAdd(false)}
					aria-label={t(kernelMessage("client.provider-add.row.add-label", { title: props.title }))}
					className="flex h-7 shrink-0 items-center gap-1 rounded-pill bg-accent-soft px-2.5 md:rounded-md md:border md:border-border-strong md:bg-transparent md:px-3"
				>
					<AppIcon size="xs" name="plus" className="text-accent-text md:hidden" />
					<span className="text-label font-medium text-accent-text md:text-text">
						{t(kernelMessage("common.action.add"))}
					</span>
				</button>
			</div>
		)),
		Match.exhaustive,
	);
}
