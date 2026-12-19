import { usePluginLocation } from "@ryot-io/plugin-client-sdk/plugin";
import { createRyotQuery, useMessages, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { PluginScreenFrame } from "@ryot-io/plugin-client-sdk/screen";
import { EmptyState, QueryStatus } from "@ryot-io/plugin-ui-sdk";

import { type ItemDetails, itemRecipe } from "../../shared/item-recipes";
import { catalogMessage } from "../../shared/messages.generated";
import { declaredQuerySource, PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";

const itemQuery = createRyotQuery<{ readonly itemId: string }, ItemDetails>(
	({ input, client }) =>
		client.data.queryDeclared(
			itemRecipe(client.pluginIdentity(PLUGIN_PACKAGE_ID)),
			declaredQuerySource("item"),
			input,
		),
	{ entityWatch: ({ input }) => ({ visible: [], foreground: [input.itemId] }) },
);

export default function ItemPage() {
	const location = usePluginLocation();
	return location.kind === "entity" ? <Item itemId={location.entityId} /> : null;
}

function Item(props: { readonly itemId: string }) {
	const item = useRyotQuery(itemQuery, { itemId: props.itemId });
	const text = useMessages(PLUGIN_PACKAGE_ID, catalogMessage);
	return (
		<PluginScreenFrame title={item.data?.name ?? null}>
			<QueryStatus query={item} onRetry={item.refetch}>
				{(found) => {
					if (found === null) {
						return <EmptyState title={text("item.not-found")} />;
					}
					return found.description === null ? null : (
						<p className="text-body text-text">{found.description}</p>
					);
				}}
			</QueryStatus>
		</PluginScreenFrame>
	);
}
