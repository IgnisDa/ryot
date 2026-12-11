import { PluginLink } from "@ryot-io/plugin-client-sdk/plugin";
import {
	createRyotQuery,
	paginationItems,
	useMessages,
	usePluginIdentity,
	useRyot,
	useRyotInfiniteQuery,
	useRyotSchedule,
	useStampedMessages,
} from "@ryot-io/plugin-client-sdk/react";
import { PluginScreenFrame } from "@ryot-io/plugin-client-sdk/screen";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { nextPageCursor } from "@ryot-io/plugin-kit/ryotql";
import { EntitySchemaSlug } from "@ryot-io/plugin-kit/schema";
import {
	Button,
	EmptyState,
	LoadMoreButton,
	QueryStatus,
	Row,
	RowGroup,
} from "@ryot-io/plugin-ui-sdk";

import { type ItemsPage, itemsRecipe } from "../../shared/item-recipes";
import { catalogMessage } from "../../shared/messages.generated";
import { declaredQuerySource, PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";

const itemsQuery = createRyotQuery<{ readonly after: string | undefined }, ItemsPage>(
	({ input, client }) =>
		client.data.queryDeclared(
			itemsRecipe(client.pluginIdentity(PLUGIN_PACKAGE_ID)),
			declaredQuerySource("items"),
			{},
			{ pages: { items: { after: input.after } } },
		),
);

export default function Home() {
	const client = useRyot();
	const schedule = useRyotSchedule();
	const items = useRyotInfiniteQuery(
		itemsQuery,
		{},
		{
			initialPageParam: undefined,
			getNextPageParam: nextPageCursor,
			getPageInput: (_input, after: string | undefined) => ({ after }),
		},
	);
	const rows = paginationItems(
		items.pages,
		(page) => page.items,
		({ id }) => id,
	);
	const { pluginId } = usePluginIdentity(PLUGIN_PACKAGE_ID);
	const text = useMessages(PLUGIN_PACKAGE_ID, catalogMessage);
	const message = useStampedMessages(PLUGIN_PACKAGE_ID, catalogMessage);
	const add = () =>
		schedule.run(
			client.screens
				.pickEntity({
					schema: { slug: EntitySchemaSlug.make("item"), owner: { pluginId, kind: "plugin" } },
				})
				.pipe(
					Effect.map((outcome) => {
						const [entityId] = outcome.kind === "selected" ? outcome.entityIds : [];
						if (entityId !== undefined) {
							client.navigation.push({ entityId, kind: "entity" });
						}
					}),
					Effect.ignore,
				),
			() => undefined,
		);
	return (
		<PluginScreenFrame
			title={message("plugin.name")}
			primaryAction={<Button onClick={add}>{text("home.add")}</Button>}
		>
			<QueryStatus
				onRetry={items.retry}
				query={{ isError: items.isError, data: items.pages.length === 0 ? undefined : rows }}
			>
				{(loaded) =>
					loaded.length === 0 ? (
						<EmptyState title={text("home.empty")} />
					) : (
						<RowGroup>
							{loaded.map((item) => (
								<Row
									key={item.id}
									title={
										<PluginLink to={{ kind: "entity", entityId: item.id }}>{item.name}</PluginLink>
									}
								/>
							))}
						</RowGroup>
					)
				}
			</QueryStatus>
			{items.hasNextPage ? (
				<LoadMoreButton
					onClick={items.loadMore}
					disabled={items.isFetching}
					isFetchingNextPage={items.isFetchingNextPage}
				/>
			) : null}
		</PluginScreenFrame>
	);
}
