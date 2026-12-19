import type { RatingScale } from "@ryot-io/contract/modules/events/rating-scale";
import type { EntityId } from "@ryot-io/contract/schema/brands";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type {
	ManageCollectionReviewsOutcome,
	ManageCollectionReviewsRequest,
} from "@ryot-io/plugin-client-contract";
import {
	paginationItems,
	useRyotInfiniteQuery,
	useRyotQuery,
} from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Card,
	Dialog,
	LoadMoreButton,
	RatingValue,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { formatDate } from "@ryot-io/plugin-ui-sdk/datetime";
import { nextPageCursor } from "@ryot-io/ryotql/paging";
import { useRef, useState } from "react";

import { collectionHeaderQuery } from "#/modules/collections/collection-header";
import { CollectionLoadDialog } from "#/modules/collections/collection-load-dialog";
import { preferencesQuery } from "#/modules/settings/preferences-service";
import { useHostScreenSession } from "#/modules/ui/host-screen-session";

import { CollectionReviewEditor } from "./review-editor";
import { type CollectionReview, collectionReviewsQuery } from "./review-service";

export function useCollectionReviewScreen() {
	const host = useHostScreenSession<ManageCollectionReviewsRequest, ManageCollectionReviewsOutcome>(
		{ kind: "cancelled" },
	);
	const session = host.session;
	return {
		open: session !== null,
		onManageCollectionReviews: host.open,
		screen:
			session === null ? null : (
				<CollectionReviewScreen
					complete={session.complete}
					collectionId={session.request.collectionId}
				/>
			),
	};
}

export function CollectionReviewScreen(props: {
	readonly collectionId: EntityId;
	readonly complete: (outcome: ManageCollectionReviewsOutcome) => void;
}) {
	const t = useT();
	const header = useRyotQuery(collectionHeaderQuery, props.collectionId);
	const changed = useRef(false);
	const close = () => props.complete({ kind: changed.current ? "changed" : "cancelled" });
	if (!header.data) {
		return (
			<CollectionLoadDialog
				onClose={close}
				failed={header.isError}
				onRetry={header.refetch}
				missing={header.data === null}
				title={t(kernelMessage("client.collections.reviews.title"))}
				closeLabel={t(kernelMessage("client.collections.reviews.close"))}
			/>
		);
	}
	return (
		<Dialog
			size="lg"
			onClose={close}
			closeLabel={t(kernelMessage("client.collections.reviews.close"))}
			title={t(
				kernelMessage("client.collections.reviews.dialog-title", { name: header.data.name }),
			)}
		>
			<CollectionReviews
				collectionId={props.collectionId}
				onChanged={() => {
					changed.current = true;
				}}
			/>
		</Dialog>
	);
}

const initialCursor: string | undefined = undefined;

function CollectionReviewCard(props: {
	readonly onEdit: () => void;
	readonly review: CollectionReview;
	readonly scale: undefined | RatingScale;
}) {
	const t = useT();
	const formatters = useFormatters();
	const { review } = props;
	const [revealed, setRevealed] = useState(false);
	const { text, rating, isSpoiler } = review.properties;
	return (
		<Card className="grid gap-3">
			<div className="flex items-center justify-between gap-3">
				<time dateTime={review.occurredAt}>
					{formatDate(formatters, "dateTime", review.occurredAt)}
				</time>
				{rating == null || props.scale === undefined ? null : (
					<RatingValue rating={rating} scale={props.scale} className="font-semibold" />
				)}
			</div>
			{text && isSpoiler && !revealed ? (
				<Button variant="secondary" onClick={() => setRevealed(true)}>
					{t(kernelMessage("ui.markdown.show-spoiler"))}
				</Button>
			) : null}
			{text && (!isSpoiler || revealed) ? (
				<p className="whitespace-pre-wrap break-words">{text}</p>
			) : null}
			<Button variant="ghost" onClick={props.onEdit}>
				{t(kernelMessage("client.collections.reviews.edit"))}
			</Button>
		</Card>
	);
}

function CollectionReviews(props: {
	readonly onChanged: () => void;
	readonly collectionId: EntityId;
}) {
	const t = useT();
	const [editor, setEditor] = useState<null | "new" | CollectionReview>(null);
	const preferences = useRyotQuery(preferencesQuery);
	const scale = preferences.data?.ratingScale;
	const query = useRyotInfiniteQuery(
		collectionReviewsQuery,
		{ collectionId: props.collectionId },
		{
			initialPageParam: initialCursor,
			getNextPageParam: nextPageCursor,
			getPageInput: (input, after: string | undefined) => ({ ...input, after, limit: 20 }),
		},
	);
	const reviews = paginationItems(
		query.pages,
		(page) => page.items,
		(row) => row.id,
	);
	return (
		<div className="grid gap-4">
			<Button onClick={() => setEditor("new")}>
				{t(kernelMessage("client.collections.reviews.post"))}
			</Button>
			{query.isPending ? (
				<StatusMessage tone="pending">
					{t(kernelMessage("client.collections.reviews.loading"))}
				</StatusMessage>
			) : null}
			{query.isError ? (
				<StatusMessage
					tone="error"
					action={{ onClick: query.retry, label: t(kernelMessage("common.action.try-again")) }}
				>
					{t(kernelMessage("client.collections.reviews.load-failed"))}
				</StatusMessage>
			) : null}
			{!query.isPending && !query.isError && reviews.length === 0 ? (
				<p>{t(kernelMessage("client.collections.reviews.empty"))}</p>
			) : null}
			<ul className="grid gap-3">
				{reviews.map((review) => (
					<li key={review.id}>
						<CollectionReviewCard scale={scale} review={review} onEdit={() => setEditor(review)} />
					</li>
				))}
			</ul>
			{query.hasNextPage ? (
				<LoadMoreButton
					onClick={query.fetchNextPage}
					isFetchingNextPage={query.isFetchingNextPage}
					label={t(kernelMessage("client.collections.reviews.load-more"))}
				/>
			) : null}
			{editor !== null && scale === undefined && preferences.isError ? (
				<StatusMessage
					tone="error"
					action={{
						onClick: preferences.refetch,
						label: t(kernelMessage("common.action.try-again")),
					}}
				>
					{t(kernelMessage("client.collections.reviews.preferences-failed"))}
				</StatusMessage>
			) : null}
			{editor !== null && scale === undefined && !preferences.isError ? (
				<StatusMessage tone="pending">
					{t(kernelMessage("client.collections.reviews.preferences-loading"))}
				</StatusMessage>
			) : null}
			{editor === null || scale === undefined ? null : (
				<CollectionReviewEditor
					scale={scale}
					collectionId={props.collectionId}
					initial={editor === "new" ? null : editor}
					onClose={() => {
						setEditor(null);
						query.refetch();
					}}
					onSaved={() => {
						props.onChanged();
						setEditor(null);
						query.refetch();
					}}
				/>
			)}
		</div>
	);
}
