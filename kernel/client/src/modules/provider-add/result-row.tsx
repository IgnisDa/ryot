import type { ProviderLibraryEntryAction } from "@ryot-io/contract/modules/entity-providers/schemas";
import type { EntityArtworkShape } from "@ryot-io/contract/modules/plugins/manifest";
import type { EntityId } from "@ryot-io/contract/schema/brands";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, IconButton, Spinner } from "@ryot-io/plugin-ui-sdk";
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
	/** Whether it is known if the result is already in the library; its actions wait for that. */
	readonly ready: boolean;
	readonly item: ProviderSearchResultItem;
	readonly entry: ProviderEntityImportEntry;
	readonly linkedEntityId: EntityId | undefined;
	readonly artworkShape: null | EntityArtworkShape;
	readonly onAdd: (eventSchemaSlug?: string) => void;
	readonly actions: readonly ProviderLibraryEntryAction[];
}) {
	const t = useT();
	const display = describeProviderSearchResultItem(props.item, t);
	const [requested, setRequested] = useState<string>();
	const add = (eventSchemaSlug?: string) => {
		setRequested(eventSchemaSlug);
		props.onAdd(eventSchemaSlug);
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
			<div className="flex min-w-0 flex-1 items-center gap-3">
				<div className="grid min-w-0 flex-1 gap-0.5">
					<p className="line-clamp-2 text-body font-medium text-text">{display.title}</p>
					{display.metaText === undefined ? null : (
						<p className="truncate text-label text-text-muted">{display.metaText}</p>
					)}
					{props.entry.status === "failed" ? (
						<p className="text-label text-text-muted">{t(props.entry.message)}</p>
					) : null}
				</div>
				<ResultAction
					onAdd={add}
					entry={props.entry}
					ready={props.ready}
					title={display.title}
					actions={props.actions}
					onRetry={() => add(requested)}
					linkedEntityId={props.linkedEntityId}
				/>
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
	readonly ready: boolean;
	readonly onRetry: () => void;
	readonly entry: ProviderEntityImportEntry;
	readonly linkedEntityId: EntityId | undefined;
	readonly onAdd: (eventSchemaSlug?: string) => void;
	readonly actions: readonly ProviderLibraryEntryAction[];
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
				onClick={props.onRetry}
				aria-label={t(kernelMessage("client.provider-add.row.retry-label", { title: props.title }))}
			>
				{t(kernelMessage("common.action.try-again"))}
			</Button>
		)),
		Match.when({ status: "idle" }, () => {
			if (!props.ready) {
				return null;
			}
			if (props.actions.length === 0) {
				return (
					<Button
						size="sm"
						variant="secondary"
						onClick={() => props.onAdd()}
						aria-label={t(
							kernelMessage("client.provider-add.row.add-label", { title: props.title }),
						)}
					>
						{t(kernelMessage("common.action.add"))}
					</Button>
				);
			}
			return (
				<div className="flex shrink-0 items-center gap-1.5">
					{props.actions.map((action) => (
						<IconButton
							tone="filled"
							key={action.eventSchemaSlug ?? "add"}
							onClick={() => props.onAdd(action.eventSchemaSlug ?? undefined)}
							label={t(
								kernelMessage("client.provider-add.row.event-label", {
									title: props.title,
									action: action.label,
								}),
							)}
						>
							<AppIcon name={action.icon} />
						</IconButton>
					))}
				</div>
			);
		}),
		Match.exhaustive,
	);
}
