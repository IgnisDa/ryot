import { PluginLink } from "@ryot-io/plugin-client-sdk/plugin";
import {
	createRyotQuery,
	useMessages,
	useRyotQuery,
	useStampedMessages,
} from "@ryot-io/plugin-client-sdk/react";
import { PluginScreenFrame } from "@ryot-io/plugin-client-sdk/screen";
import { EmptyState, QueryStatus, Row, RowGroup } from "@ryot-io/plugin-ui-sdk";

import { catalogMessage } from "../../shared/messages.generated";
import { declaredQuerySource, PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { recentRecipe } from "../../shared/recent-recipe";

const recentQuery = createRyotQuery(({ client }) =>
	client.data.queryDeclared(recentRecipe(), declaredQuerySource("recent"), {}),
);

export default function Recent() {
	const recent = useRyotQuery(recentQuery);
	const text = useMessages(PLUGIN_PACKAGE_ID, catalogMessage);
	const message = useStampedMessages(PLUGIN_PACKAGE_ID, catalogMessage);
	return (
		<PluginScreenFrame title={message("plugin.name")}>
			<QueryStatus query={recent} onRetry={recent.refetch}>
				{(items) =>
					items.length === 0 ? (
						<EmptyState title={text("recent.empty")} />
					) : (
						<RowGroup>
							{items.map((item) => (
								<Row
									key={item.id}
									description={text("recent.added", { at: new Date(item.createdAt) })}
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
