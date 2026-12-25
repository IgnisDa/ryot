import type { ProviderLibraryEntryAction } from "@ryot-io/contract/modules/entity-providers/schemas";
import type { EntityArtworkShape } from "@ryot-io/contract/modules/plugins/manifest";
import type { EntityId } from "@ryot-io/contract/schema/brands";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, IconButton, Spinner } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { artworkFit, EntityArtWell } from "@ryot-io/plugin-ui-sdk/sync";
import clsx from "clsx";
import { Match } from "effect";
import { type ReactNode, useState } from "react";

import type { ProviderEntityImportEntry } from "#/modules/provider-add/import-controller";
import { describeProviderSearchResultItem } from "#/modules/provider-add/result-display";
import type { ProviderSearchResultItem } from "#/modules/provider-add/search-controller";

const ARTWORK_WIDTHS: Record<EntityArtworkShape, string> = {
	logo: "w-16",
	wide: "w-28",
	square: "w-16",
	portrait: "w-11",
};

export function ProviderSearchResultRow(props: {
	readonly ready: boolean;
	readonly hideArt?: true;
	readonly item: ProviderSearchResultItem;
	readonly entry: ProviderEntityImportEntry;
	readonly linkedEntityId: EntityId | undefined;
	/** Shows more about the item; absent where the row already does. */
	readonly onPreview?: undefined | (() => void);
	readonly artworkShape: null | EntityArtworkShape;
	readonly onAdd: (eventSchemaSlug?: string) => void;
	readonly actions: readonly ProviderLibraryEntryAction[];
	readonly onOpenItem: undefined | ((entityId: EntityId) => void);
}) {
	const t = useT();
	const formatters = useFormatters();
	const display = describeProviderSearchResultItem(props.item, t, formatters);
	const [requested, setRequested] = useState<string>();
	const { onPreview, onOpenItem } = props;
	const addedId =
		props.linkedEntityId ?? (props.entry.status === "imported" ? props.entry.entityId : undefined);
	const openAdded =
		addedId === undefined || onOpenItem === undefined ? undefined : () => onOpenItem(addedId);
	const press = openAdded ?? onPreview;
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
			<RowTarget
				onPress={press}
				label={t(
					openAdded === undefined
						? kernelMessage("client.provider-add.row.preview", { title: display.title })
						: kernelMessage("client.provider-add.row.open", { title: display.title }),
				)}
			>
				{props.hideArt ? null : (
					<EntityArtWell
						state="absent"
						url={display.imageUrl}
						monogram={display.title}
						fit={artworkFit(props.artworkShape)}
						className={clsx(
							"h-16 shrink-0 rounded-md",
							ARTWORK_WIDTHS[props.artworkShape ?? "portrait"],
						)}
					/>
				)}
				<div className="grid min-w-0 flex-1 gap-0.5">
					<p className="line-clamp-2 text-body font-medium text-text">{display.title}</p>
					{display.metaText === undefined ? null : (
						<p className="line-clamp-2 text-label text-text-muted">{display.metaText}</p>
					)}
					{props.entry.status === "failed" ? (
						<p className="text-label text-text-muted">{t(props.entry.message)}</p>
					) : null}
				</div>
			</RowTarget>
			<ResultAction
				onAdd={add}
				onOpen={openAdded}
				entry={props.entry}
				ready={props.ready}
				title={display.title}
				actions={props.actions}
				onRetry={() => add(requested)}
				linkedEntityId={props.linkedEntityId}
			/>
		</div>
	);
}

function RowTarget(props: {
	readonly label: Text;
	readonly children: ReactNode;
	readonly onPress: undefined | (() => void);
}) {
	const className = "flex min-w-0 flex-1 items-center gap-3 rounded-md text-left";
	return props.onPress === undefined ? (
		<div className={className}>{props.children}</div>
	) : (
		<button
			type="button"
			onClick={props.onPress}
			aria-label={props.label}
			className={clsx(
				className,
				"transition-colors duration-100 hover:bg-hover motion-reduce:transition-none",
			)}
		>
			{props.children}
		</button>
	);
}

function Added(props: { readonly title: string; readonly onOpen: undefined | (() => void) }) {
	const t = useT();
	return (
		<span className="flex shrink-0 items-center gap-2">
			<span className="flex items-center gap-1.5 text-label text-text-muted">
				<AppIcon size="sm" name="check" className="text-success" />
				{t(kernelMessage("client.provider-add.row.added"))}
			</span>
			{props.onOpen === undefined ? null : (
				<Button
					size="sm"
					variant="secondary"
					onClick={props.onOpen}
					aria-label={t(kernelMessage("client.provider-add.row.open", { title: props.title }))}
				>
					{t(kernelMessage("client.provider-add.row.open-action"))}
				</Button>
			)}
		</span>
	);
}

function ResultAction(props: {
	readonly title: string;
	readonly ready: boolean;
	readonly onRetry: () => void;
	readonly onOpen: undefined | (() => void);
	readonly entry: ProviderEntityImportEntry;
	readonly linkedEntityId: EntityId | undefined;
	readonly onAdd: (eventSchemaSlug?: string) => void;
	readonly actions: readonly ProviderLibraryEntryAction[];
}) {
	const t = useT();
	if (props.linkedEntityId !== undefined) {
		return <Added title={props.title} onOpen={props.onOpen} />;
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
		Match.when({ status: "imported" }, () => <Added title={props.title} onOpen={props.onOpen} />),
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
