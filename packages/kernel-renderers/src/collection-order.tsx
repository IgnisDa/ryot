import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { type RyotClient, RyotClientError } from "@ryot-io/plugin-client-sdk";
import { usePluginScreenSurface } from "@ryot-io/plugin-client-sdk/plugin";
import {
	createRyotMutation,
	createRyotQuery,
	paginationItems,
	type RyotSubmission,
	useEntityName,
	useEntitySchemaName,
	useRyot,
	useRyotInfiniteQuery,
	useRyotSchedule,
	useRyotSubmission,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import { PluginScreenFrame } from "@ryot-io/plugin-client-sdk/screen";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { nextPageCursor } from "@ryot-io/plugin-kit/ryotql";
import {
	Button,
	EmptyState,
	IconButton,
	LoadMoreButton,
	ReorderableList,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import {
	collectionArguments,
	collectionMembersRecipe,
	type CollectionMembersResult,
} from "@ryot-io/ryotql-recipes/collections";
import clsx from "clsx";
import { useEffect, useState } from "react";

type Move = Parameters<RyotClient["collections"]["reorderMembership"]>[0];
const moveMutation = createRyotMutation(
	({ input, client }: { client: RyotClient; input: RyotSubmission<Move> }) =>
		client.collections.reorderMembership(input.input),
);

const jumps = [
	{ kind: "start", icon: "arrow-up-to-line" },
	{ kind: "end", icon: "arrow-down-to-line" },
] as const;

export const CollectionOrder = ({
	name,
	onClose,
	collectionId,
}: {
	readonly name: string;
	readonly onClose: () => void;
	readonly collectionId: string;
}) => {
	const t = useT();
	const schemaName = useEntitySchemaName();
	const entityName = useEntityName();
	const ryot = useRyot();
	const schedule = useRyotSchedule();
	const { scrollRootRef } = usePluginScreenSurface();
	const [query] = useState(() =>
		createRyotQuery<null | string, CollectionMembersResult>(
			({ input, client }) =>
				client.data.query(collectionMembersRecipe(), collectionArguments(collectionId), {
					pages: { members: input === null ? {} : { after: input } },
				}),
			{ cancelOnUnmount: true },
		),
	);
	const result = useRyotInfiniteQuery(query, undefined, {
		initialPageParam: null,
		getNextPageParam: nextPageCursor,
		getPageInput: (_input, cursor: null | string) => cursor,
	});
	const move = useRyotSubmission(moveMutation);
	const { refetch } = result;
	useEffect(() => {
		if (move.data !== undefined) {
			refetch();
		}
	}, [move.data, refetch]);
	const items = paginationItems(
		result.pages,
		(page) => page.items,
		(item) => item.entityId,
	);
	const busy =
		move.isPending ||
		result.stale ||
		move.status === "retained" ||
		result.isFetching ||
		result.isError ||
		(move.data !== undefined && (result.data?.orderRevision ?? -1) < move.data.orderRevision);
	const submit = (entityId: string, destination: Move["destination"]) => {
		if (busy || result.data === undefined) {
			return;
		}
		move.submit({
			entityId,
			destination,
			collectionId,
			expectedRevision: result.data.orderRevision,
		});
	};
	const feedback = (kind: "impact" | "selection") =>
		schedule.run(ryot.device({ kind, action: "haptic" }).pipe(Effect.ignore), () => {});
	const reload = () => {
		move.abandon();
		result.refetch();
	};
	return (
		<PluginScreenFrame
			titleIcon="library"
			title={kernelMessage("renderer.collection-order.title", { name })}
			actions={
				<Button onClick={onClose} disabled={move.isPending}>
					{t(kernelMessage("common.action.done"))}
				</Button>
			}
		>
			<p className="text-body text-text-muted">
				{t(kernelMessage("renderer.collection-order.instructions"))}
			</p>
			{move.error !== null && (
				<StatusMessage tone="error">
					{t(
						kernelMessage(
							move.error instanceof RyotClientError && move.error.reason === "collection-stale"
								? "renderer.collection-order.stale"
								: "renderer.collection-order.unconfirmed",
						),
					)}
					{move.error instanceof RyotClientError &&
						(move.error.reason === "transport" || move.error.reason === "malformed-result") && (
							<Button onClick={move.retry}>
								{t(kernelMessage("renderer.collection-order.retry-move"))}
							</Button>
						)}
					<Button onClick={reload}>{t(kernelMessage("sdk.browser.reload-collection"))}</Button>
				</StatusMessage>
			)}
			{result.isError && (
				<StatusMessage
					tone="error"
					action={{ onClick: reload, label: t(kernelMessage("sdk.browser.reload-collection")) }}
				>
					{t(kernelMessage("renderer.collection-order.load-failed"))}
				</StatusMessage>
			)}
			{result.isPending && (
				<StatusMessage tone="pending">
					{t(kernelMessage("renderer.collection-order.loading"))}
				</StatusMessage>
			)}
			{move.isPending && (
				<StatusMessage tone="pending">
					{t(kernelMessage("renderer.collection-order.saving"))}
				</StatusMessage>
			)}
			<fieldset
				disabled={busy}
				className="m-0 min-w-0 overflow-hidden rounded-lg border border-border-card bg-surface p-0"
			>
				<legend className="sr-only">{t(kernelMessage("renderer.collection-order.label"))}</legend>
				<ReorderableList
					items={items}
					itemHeight={60}
					itemLabel={entityName}
					scrollRef={scrollRootRef}
					itemKey={(item) => item.entityId}
					onPickUp={() => feedback("impact")}
					onDrop={() => feedback("selection")}
					label={t(kernelMessage("renderer.collection-order.label"))}
					onReorder={(from, to) => {
						const reordered = [...items];
						const [member] = reordered.splice(from, 1);
						if (member === undefined) {
							return;
						}
						reordered.splice(to, 0, member);
						const next = reordered[to + 1];
						const previous = reordered[to - 1];
						let destination: Move["destination"] = { kind: "start" };
						if (next !== undefined) {
							destination = { kind: "before", entityId: next.entityId };
						} else if (previous !== undefined) {
							destination = { kind: "after", entityId: previous.entityId };
						}
						submit(member.entityId, destination);
					}}
					renderItem={({ item, index, handle, isDragging }) => (
						<div
							className={clsx(
								"group flex h-15 items-center gap-2 border-b border-border pr-2 pl-1 [li:last-child>&]:border-b-0",
								isDragging ? "rounded-md bg-raised" : "bg-surface hover:bg-hover",
							)}
						>
							{handle}
							<span className="w-7 shrink-0 text-right text-label text-text-muted tabular-nums">
								{index + 1}
							</span>
							<div className="grid min-w-0 flex-1 gap-0.5 pl-2">
								<span className="truncate text-body font-medium text-text">{entityName(item)}</span>
								<span className="truncate text-label text-text-muted">{schemaName(item)}</span>
							</div>
							<div className="flex shrink-0 items-center gap-0.5 transition-opacity pointer-fine:opacity-0 pointer-fine:group-focus-within:opacity-100 pointer-fine:group-hover:opacity-100">
								{jumps.map(({ kind, icon }) => (
									<IconButton
										size="sm"
										key={kind}
										onClick={() => {
											feedback("selection");
											submit(item.entityId, { kind });
										}}
										label={t(
											kernelMessage("renderer.collection-order.jump", {
												kind,
												name: entityName(item),
											}),
										)}
									>
										<AppIcon name={icon} />
									</IconButton>
								))}
							</div>
						</div>
					)}
				/>
			</fieldset>
			{result.hasNextPage && (
				<LoadMoreButton
					disabled={busy}
					className="self-center"
					onClick={result.fetchNextPage}
					isFetchingNextPage={result.isFetchingNextPage}
					label={t(kernelMessage("common.action.load-more"))}
				/>
			)}
			{!result.isPending && items.length === 0 && !result.isError && (
				<EmptyState description={t(kernelMessage("renderer.collection-detail.empty"))} />
			)}
		</PluginScreenFrame>
	);
};
