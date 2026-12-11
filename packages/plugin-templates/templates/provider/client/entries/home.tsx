import { PluginLink } from "@ryot-io/plugin-client-sdk/plugin";
import {
	createRyotQuery,
	useMessages,
	usePluginIdentity,
	useRyot,
	useRyotQuery,
	useRyotSchedule,
	useStampedMessages,
} from "@ryot-io/plugin-client-sdk/react";
import { PluginScreenFrame } from "@ryot-io/plugin-client-sdk/screen";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { EntitySchemaSlug } from "@ryot-io/plugin-kit/schema";
import { Button, EmptyState, QueryStatus, Row, RowGroup } from "@ryot-io/plugin-ui-sdk";

import { itemsRecipe } from "../../shared/item-recipes";
import { catalogMessage } from "../../shared/messages.generated";
import { declaredQuerySource, PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";

const itemsQuery = createRyotQuery(({ client }) =>
	client.data.queryDeclared(
		itemsRecipe(client.pluginIdentity(PLUGIN_PACKAGE_ID)),
		declaredQuerySource("items"),
		{},
	),
);

export default function Home() {
	const client = useRyot();
	const schedule = useRyotSchedule();
	const items = useRyotQuery(itemsQuery);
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
			<QueryStatus query={items} onRetry={items.refetch}>
				{(rows) =>
					rows.length === 0 ? (
						<EmptyState title={text("home.empty")} />
					) : (
						<RowGroup>
							{rows.map((item) => (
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
		</PluginScreenFrame>
	);
}
