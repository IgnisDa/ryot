import type { EntityId } from "@ryot-io/contract/schema/brands";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { RyotClient } from "@ryot-io/plugin-client-sdk";
import {
	createRyotQuery,
	paginationItems,
	useRyotInfiniteQuery,
} from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Dialog,
	Field,
	LoadMoreButton,
	Notice,
	StatusMessage,
	TextField,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import type { Recipe } from "@ryot-io/ryotql";
import {
	collectionPickerRecipe,
	type CollectionPickerResult,
} from "@ryot-io/ryotql-recipes/collections";
import { nextPageCursor, PaginationError } from "@ryot-io/ryotql/paging";
import { type ReactNode, useState } from "react";

import { CollectionEditor } from "#/modules/collections/collection-editor";

export type ChosenCollection = Pick<CollectionOption, "id" | "added" | "hasFields">;

type CollectionOption = CollectionPickerResult["items"][number];

const collectionOptions = createRyotQuery(
	({
		input,
		client,
	}: {
		readonly client: RyotClient;
		readonly input: Recipe.Arguments<typeof collectionPickerRecipe> & {
			readonly after?: string;
			readonly limit?: number;
		};
	}) =>
		client.data.query(
			collectionPickerRecipe,
			{
				search: input.search,
				...(input.entityId === undefined ? {} : { entityId: input.entityId }),
			},
			{ pages: { collections: { after: input.after } } },
		),
);

export function CollectionPicker(props: {
	readonly title: Text;
	readonly closeLabel: Text;
	readonly footer: ReactNode;
	readonly onClose: () => void;
	readonly error?: Text | undefined;
	readonly entityId?: EntityId | undefined;
	/** The collection being added to, whose row shows progress while the rest wait. */
	readonly pendingId?: EntityId | undefined;
	readonly onChosen: (collection: ChosenCollection) => void;
}) {
	const t = useT();
	const [search, setSearch] = useState("");
	const [creating, setCreating] = useState<null | string>(null);
	if (creating !== null) {
		return (
			<CollectionEditor
				initialName={creating}
				onClose={() => setCreating(null)}
				onDeleted={() => setCreating(null)}
				onSaved={(id, { hasFields }) => {
					setCreating(null);
					props.onChosen({ id, hasFields, added: false });
				}}
			/>
		);
	}
	const query = search.trim();
	return (
		<Dialog
			title={props.title}
			footer={props.footer}
			onClose={props.onClose}
			closeLabel={props.closeLabel}
			dismissible={props.pendingId === undefined}
		>
			<div className="grid gap-3">
				<Field label={t(kernelMessage("client.collections.picker.search"))}>
					{(control) => (
						<TextField
							{...control}
							value={search}
							onChange={(event) => setSearch(event.target.value)}
						/>
					)}
				</Field>
				<Button variant="secondary" onClick={() => setCreating(query)}>
					{t(
						query === ""
							? kernelMessage("renderer.collections.new")
							: kernelMessage("client.collections.picker.create-and-add", { name: query }),
					)}
				</Button>
				{props.error === undefined ? null : <Notice tone="danger">{props.error}</Notice>}
				<CollectionOptions
					key={search}
					search={search}
					entityId={props.entityId}
					onSelect={props.onChosen}
					pendingId={props.pendingId}
				/>
			</div>
		</Dialog>
	);
}

function CollectionOptions(props: {
	readonly search: string;
	readonly entityId: EntityId | undefined;
	readonly pendingId: EntityId | undefined;
	readonly onSelect: (option: CollectionOption) => void;
}) {
	const t = useT();
	const result = useRyotInfiniteQuery(
		collectionOptions,
		{ search: props.search, ...(props.entityId === undefined ? {} : { entityId: props.entityId }) },
		{
			initialPageParam: undefined,
			getNextPageParam: nextPageCursor,
			getPageInput: (input, after: string | undefined) => ({
				...input,
				...(after === undefined ? {} : { after }),
			}),
		},
	);
	const items = paginationItems(
		result.pages,
		({ items: pageItems }) => pageItems,
		({ id }) => id,
	);
	const errorNotice =
		result.error instanceof PaginationError ? (
			<Notice tone="danger">{t(kernelMessage("client.collections.picker.more-failed"))}</Notice>
		) : (
			<StatusMessage
				tone="error"
				action={{ onClick: result.retry, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.collections.picker.load-failed"))}
			</StatusMessage>
		);
	if (result.pages.length === 0) {
		return result.isError ? (
			errorNotice
		) : (
			<StatusMessage tone="pending">
				{t(kernelMessage("client.collections.picker.loading"))}
			</StatusMessage>
		);
	}
	if (items.length === 0 && result.pageParams[0] === undefined) {
		return (
			<p role="status">
				{t(
					props.search.trim() === ""
						? kernelMessage("client.collections.picker.empty")
						: kernelMessage("client.collections.picker.no-match"),
				)}
			</p>
		);
	}
	return (
		<>
			<ul className="grid gap-2">
				{items.map((option) => (
					<li key={option.id}>
						<Button
							width="full"
							variant="secondary"
							onClick={() => props.onSelect(option)}
							loading={props.pendingId === option.id}
							disabled={props.pendingId !== undefined}
						>
							<span className="min-w-0 flex-1 text-left wrap-break-word">{option.name}</span>
							{option.added ? (
								<span className="flex shrink-0 items-center gap-1 text-label text-brand-text">
									<AppIcon size="xs" name="check" />
									{t(kernelMessage("client.collections.picker.added"))}
								</span>
							) : null}
						</Button>
					</li>
				))}
			</ul>
			{result.isError ? errorNotice : null}
			{result.hasNextPage && !result.isError ? (
				<LoadMoreButton
					variant="secondary"
					onClick={result.fetchNextPage}
					disabled={result.isFetchingNextPage}
					isFetchingNextPage={result.isFetchingNextPage}
					label={t(kernelMessage("client.collections.picker.show-more"))}
				/>
			) : null}
		</>
	);
}
