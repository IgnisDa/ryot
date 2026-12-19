import { PluginLink } from "@ryot-io/plugin-client-sdk/plugin";
import {
	createRyotMutation,
	createRyotQuery,
	formatError,
	paginationItems,
	useFormatters,
	useMessages,
	useRyotInfiniteQuery,
	useRyotMutation,
	useStampedMessages,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import { PluginScreenFrame } from "@ryot-io/plugin-client-sdk/screen";
import { nextPageCursor } from "@ryot-io/plugin-kit/ryotql";
import {
	Button,
	buttonClassName,
	EmptyState,
	LoadMoreButton,
	QueryStatus,
	Row,
	RowGroup,
} from "@ryot-io/plugin-ui-sdk";
import { formatDate } from "@ryot-io/plugin-ui-sdk/datetime";

import { type ItemsPage, itemsRecipe } from "../../shared/items-recipe";
import { LogItemInput, LogItemOutput } from "../../shared/log-item";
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

const logItem = createRyotMutation<typeof LogItemInput.Type, typeof LogItemOutput.Type>(
	({ input, client }) =>
		client.operations.invoke({
			input,
			slug: "log-item",
			output: LogItemOutput,
			inputSchema: LogItemInput,
			packageId: PLUGIN_PACKAGE_ID,
		}),
);

export default function Home() {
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
	const text = useMessages(PLUGIN_PACKAGE_ID, catalogMessage);
	const message = useStampedMessages(PLUGIN_PACKAGE_ID, catalogMessage);
	return (
		<PluginScreenFrame
			title={message("plugin.name")}
			primaryAction={
				<PluginLink
					className={buttonClassName("primary")}
					to={{ path: "/new", kind: "plugin-route", packageId: PLUGIN_PACKAGE_ID }}
				>
					{text("home.add")}
				</PluginLink>
			}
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
								<ItemRow item={item} key={item.id} />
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

function ItemRow(props: {
	readonly item: {
		readonly id: string;
		readonly name: string;
		readonly lastLoggedAt: null | string;
	};
}) {
	const t = useT();
	const formatters = useFormatters();
	const log = useRyotMutation(logItem);
	const text = useMessages(PLUGIN_PACKAGE_ID, catalogMessage);
	const { item } = props;
	const logged =
		item.lastLoggedAt === null
			? text("home.never-logged")
			: text("home.last-logged", { date: formatDate(formatters, "date", item.lastLoggedAt) });
	return (
		<Row
			description={log.error === null ? logged : formatError(t, log.error)}
			title={<PluginLink to={{ kind: "entity", entityId: item.id }}>{item.name}</PluginLink>}
			trailing={
				<Button
					size="sm"
					variant="secondary"
					disabled={log.isPending}
					aria-label={text("home.log-label", { name: item.name })}
					onClick={() => log.mutate({ itemId: item.id, loggedAt: new Date().toISOString() })}
				>
					{text("home.log")}
				</Button>
			}
		/>
	);
}
