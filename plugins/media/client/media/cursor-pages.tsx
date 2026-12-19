import type { ManagedAssetLocator } from "@ryot-io/plugin-client-sdk";
import {
	ManagedAssetProvider,
	type RyotQuery,
	useRyotInfiniteQuery,
} from "@ryot-io/plugin-client-sdk/react";
import { nextPageCursor } from "@ryot-io/plugin-kit/ryotql";
import { LoadMoreButton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import type { ReactNode } from "react";

import { useMediaMessages } from "../messages";
import type { MediaCursorPage } from "./cursor-page-state";
import type { MediaStatusCopy } from "./detail-screen";
import { MediaLoadError, MediaRefreshStatus } from "./primitives";

export type MediaCursorPagesCopy = {
	readonly empty: string;
	readonly error: MediaStatusCopy;
	readonly loading: MediaStatusCopy;
};

type MediaCursorPagesProps<Item, Selection, Input> = {
	readonly input: Selection;
	readonly copy: MediaCursorPagesCopy;
	readonly query: RyotQuery<Input, MediaCursorPage<Item>>;
	readonly renderItems: (items: readonly Item[]) => ReactNode;
	readonly getPageInput: (input: Selection, after: null | string) => Input;
	readonly assets: (items: readonly Item[]) => readonly ManagedAssetLocator[];
};

export function MediaCursorPages<Item, Selection, Input>(
	props: MediaCursorPagesProps<Item, Selection, Input>,
) {
	const text = useMediaMessages();
	const result = useRyotInfiniteQuery(props.query, props.input, {
		initialPageParam: null,
		getPageInput: props.getPageInput,
		getNextPageParam: nextPageCursor,
	});
	if (result.pages.length === 0 && result.isPending) {
		return <StatusMessage tone="pending">{props.copy.loading.title}</StatusMessage>;
	}
	if (result.pages.length === 0 && result.isError) {
		return <MediaLoadError onRetry={result.retry} message={props.copy.error.title} />;
	}
	const items = result.pages.flatMap((page) => page.items);
	if (items.length === 0) {
		return <p className="text-label text-text-muted">{props.copy.empty}</p>;
	}
	return (
		<>
			{result.errorOperation === "refresh" ? <MediaRefreshStatus result={result} /> : null}
			<ManagedAssetProvider assets={props.assets(items)}>
				{props.renderItems(items)}
			</ManagedAssetProvider>
			{result.errorOperation === "append" && result.isError ? (
				<StatusMessage
					tone="error"
					action={{ onClick: result.retry, label: text("common.action.try-again") }}
				>
					{props.copy.error.title}
				</StatusMessage>
			) : null}
			{!result.hasNextPage || result.errorOperation === "append" ? null : (
				<div className="pt-1">
					<LoadMoreButton
						disabled={result.isFetching}
						onClick={result.fetchNextPage}
						onVisible={result.fetchNextPage}
						isFetchingNextPage={result.isFetchingNextPage}
					/>
				</div>
			)}
		</>
	);
}
