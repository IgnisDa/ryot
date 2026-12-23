import { useEntitlement, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { EntitlementNotice } from "@ryot-io/plugin-ui-sdk";

import {
	latestCompletionSuggestionsQuery,
	latestCompletionSuggestionsRecipe,
} from "../../shared/discovery-recipes";
import { declaredQuerySource, PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { mediaAspectOf } from "../../shared/schema-aspects";
import { useMediaMessages } from "../messages";
import { HomeRail, type HomeRailPlacement } from "./home-rail";
import { createHomeSectionQuery } from "./section-query";

const suggestionsQuery = createHomeSectionQuery(
	(_input: void, client) =>
		client.data
			.queryDeclared(
				latestCompletionSuggestionsRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
				declaredQuerySource(latestCompletionSuggestionsQuery),
				{},
				{ pages: { items: { limit: 20 } } },
			)
			.pipe(Effect.map((suggestions) => ({ suggestions }))),
	({ suggestions }) => [
		...(suggestions.source === null ? [] : [suggestions.source.id]),
		...suggestions.items.map(({ id }) => id),
	],
);

export function SuggestionsRail(props: {
	readonly compact: boolean;
	readonly placement?: HomeRailPlacement;
}) {
	if (useEntitlement("pro").granted) {
		return <EntitledSuggestionsRail compact={props.compact} placement={props.placement} />;
	}
	return props.placement?.kind === "section" ? <EntitlementNotice entitlement="pro" /> : null;
}

function EntitledSuggestionsRail(props: {
	readonly compact: boolean;
	readonly placement: undefined | HomeRailPlacement;
}) {
	const text = useMediaMessages();
	const result = useRyotQuery(suggestionsQuery);
	const source = result.data?.suggestions.source;
	return (
		<HomeRail
			result={result}
			compact={props.compact}
			placement={props.placement}
			title={
				source
					? text("home.suggestions.title-from", { name: source.name })
					: text("home-section.suggestions.name")
			}
			tiles={({ suggestions }) =>
				suggestions.items.map((item) => ({
					item,
					key: item.id,
					aspect: mediaAspectOf(item.schemaSlug),
				}))
			}
		/>
	);
}
