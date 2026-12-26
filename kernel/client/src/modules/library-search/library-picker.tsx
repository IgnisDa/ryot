import type { EntitySchemaReference } from "@ryot-io/contract/modules/plugins/references";
import type { EntityId } from "@ryot-io/contract/schema/brands";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { ManagedAssetProvider } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	EmptyState,
	IconButton,
	LoadMoreButton,
	SearchField,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import { Array as Arr } from "effect";
import { useMemo, useState } from "react";

import { SheetFooter, SheetModal } from "#/modules/ui/sheet-modal";

import { LibraryArt, managedImages } from "./library-art";
import { type LibraryItem, useLibrarySearch } from "./use-library-search";

export function LibraryItemContent(props: {
	readonly item: LibraryItem;
	readonly showType: boolean;
}) {
	const { item } = props;
	return (
		<>
			{item.hasArt ? (
				<LibraryArt label={item.name} image={item.image} />
			) : (
				<AppIcon name={item.icon} className="shrink-0 text-text-muted" />
			)}
			<span className="grid min-w-0 flex-1">
				<span className="truncate text-body font-medium text-text">{item.name}</span>
				{item.detail === undefined ? null : (
					<span className="truncate text-label text-text-muted">{item.detail}</span>
				)}
			</span>
			{props.showType ? (
				<span className="shrink-0 text-label text-text-muted">{item.type}</span>
			) : null}
		</>
	);
}

/** Chooses among the person's own items: one at a time, or several to act on together. */
export function LibraryPicker(props: {
	readonly title: Text;
	readonly onClose: () => void;
	readonly excluding?: readonly EntityId[];
	readonly schema?: undefined | EntitySchemaReference;
	readonly several?: { readonly submit: (count: number) => Text };
	readonly onChosen: (entityIds: readonly [EntityId, ...EntityId[]]) => void;
}) {
	const t = useT();
	const { several } = props;
	const [query, setQuery] = useState("");
	const [chosen, setChosen] = useState<readonly EntityId[]>([]);
	const search = useLibrarySearch({
		query,
		enabled: true,
		schema: props.schema,
		excluding: props.excluding,
	});
	const { items } = search;
	const assets = useMemo(() => managedImages(items.map(({ image }) => image)), [items]);
	const choose = (entityId: EntityId) => {
		if (several === undefined) {
			props.onChosen([entityId]);
			return;
		}
		setChosen((current) =>
			current.includes(entityId) ? current.filter((id) => id !== entityId) : [...current, entityId],
		);
	};
	return (
		<SheetModal size="tall" label={props.title} onClose={props.onClose}>
			<div className="grid gap-3 p-4 pb-3">
				<div className="flex items-center gap-2">
					<h2 className="min-w-0 flex-1 text-heading font-semibold text-text">{props.title}</h2>
					<IconButton onClick={props.onClose} label={t(kernelMessage("common.action.close"))}>
						<AppIcon name="x" />
					</IconButton>
				</div>
				<SearchField
					autoFocus
					value={query}
					onChange={setQuery}
					label={t(kernelMessage("client.library-picker.search"))}
					placeholder={t(kernelMessage("client.library-picker.search"))}
				/>
			</div>
			<div className="min-h-64 flex-1 overflow-y-auto px-2 pb-4">
				{items.length === 0 && !search.pending && !search.failed ? (
					<EmptyState
						title={t(
							query.trim() === ""
								? kernelMessage("client.library-picker.empty")
								: kernelMessage("client.library-picker.no-matches", { query: query.trim() }),
						)}
					/>
				) : null}
				<ManagedAssetProvider assets={assets}>
					<ul className="grid" aria-busy={search.pending || undefined}>
						{items.map((item) => (
							<li key={item.entityId}>
								<PickerRow
									item={item}
									showType={props.schema === undefined}
									onChoose={() => choose(item.entityId)}
									checked={several === undefined ? undefined : chosen.includes(item.entityId)}
								/>
							</li>
						))}
					</ul>
				</ManagedAssetProvider>
				{search.failed && !search.pending ? (
					<StatusMessage
						tone="error"
						className="px-2"
						action={{ onClick: search.retry, label: t(kernelMessage("common.action.try-again")) }}
					>
						{t(
							kernelMessage(
								items.length === 0
									? "client.library-picker.failed"
									: "client.library-picker.partly-failed",
							),
						)}
					</StatusMessage>
				) : null}
				{search.hasMore ? (
					<div className="flex justify-center pt-3">
						<LoadMoreButton
							onClick={search.loadMore}
							onVisible={search.loadMore}
							isFetchingNextPage={search.isFetchingNextPage}
						/>
					</div>
				) : null}
			</div>
			{several === undefined ? null : (
				<SheetFooter>
					<Button
						disabled={chosen.length === 0}
						onClick={() => {
							if (Arr.isReadonlyArrayNonEmpty(chosen)) {
								props.onChosen(chosen);
							}
						}}
					>
						{several.submit(chosen.length)}
					</Button>
				</SheetFooter>
			)}
		</SheetModal>
	);
}

function PickerRow(props: {
	readonly item: LibraryItem;
	readonly showType: boolean;
	readonly onChoose: () => void;
	readonly checked: boolean | undefined;
}) {
	const { checked } = props;
	return (
		<button
			type="button"
			aria-checked={checked}
			onClick={props.onChoose}
			role={checked === undefined ? undefined : "checkbox"}
			className="flex min-h-12 w-full items-center gap-3 rounded-md px-2 py-1.5 text-left transition-colors duration-100 hover:bg-hover motion-reduce:transition-none"
		>
			{checked === undefined ? null : (
				<span
					className={clsx(
						"grid size-5 shrink-0 place-items-center rounded-sm border",
						checked ? "border-brand bg-brand text-surface" : "border-border-strong",
					)}
				>
					{checked ? <AppIcon size="xs" name="check" /> : null}
				</span>
			)}
			<LibraryItemContent item={props.item} showType={props.showType} />
		</button>
	);
}
