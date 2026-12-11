import { PluginLink } from "@ryot-io/plugin-client-sdk/plugin";
import {
	createRyotMutation,
	createRyotQuery,
	formatError,
	useMessages,
	useRyotMutation,
	useRyotQuery,
	useStampedMessages,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import { PluginScreenFrame } from "@ryot-io/plugin-client-sdk/screen";
import {
	Button,
	buttonClassName,
	EmptyState,
	QueryStatus,
	Row,
	RowGroup,
} from "@ryot-io/plugin-ui-sdk";

import { itemsRecipe } from "../../shared/items-recipe";
import { LogItemInput, LogItemOutput } from "../../shared/log-item";
import { catalogMessage } from "../../shared/messages.generated";
import { declaredQuerySource, PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";

const itemsQuery = createRyotQuery(({ client }) =>
	client.data.queryDeclared(
		itemsRecipe(client.pluginIdentity(PLUGIN_PACKAGE_ID)),
		declaredQuerySource("items"),
		{},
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
	const items = useRyotQuery(itemsQuery);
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
			<QueryStatus query={items} onRetry={items.refetch}>
				{(rows) =>
					rows.length === 0 ? (
						<EmptyState title={text("home.empty")} />
					) : (
						<RowGroup>
							{rows.map((item) => (
								<ItemRow item={item} key={item.id} />
							))}
						</RowGroup>
					)
				}
			</QueryStatus>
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
	const log = useRyotMutation(logItem);
	const text = useMessages(PLUGIN_PACKAGE_ID, catalogMessage);
	const { item } = props;
	const logged =
		item.lastLoggedAt === null
			? text("home.never-logged")
			: text("home.last-logged", { at: new Date(item.lastLoggedAt) });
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
