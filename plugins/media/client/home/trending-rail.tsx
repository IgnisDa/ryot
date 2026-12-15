import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { trendingLatestMediaRecipe } from "../../shared/discovery-recipes";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { useMediaMessages } from "../messages";
import { mediaAspectOf } from "../schema-aspects";
import { HomeRail, type HomeRailPlacement, HomeTileBadge } from "./home-rail";
import { createHomeSectionQuery } from "./section-query";

const trendingQuery = createHomeSectionQuery(
	(_input: void, client) =>
		client.data
			.query(
				trendingLatestMediaRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
				{},
				{ pages: { trending: { limit: 20 } } },
			)
			.pipe(Effect.map((trending) => ({ trending }))),
	({ trending }) => trending.items.map(({ id }) => id),
);

export function TrendingRail(props: {
	readonly compact: boolean;
	readonly placement?: HomeRailPlacement;
}) {
	const text = useMediaMessages();
	return (
		<HomeRail
			compact={props.compact}
			placement={props.placement}
			title={text("home.trending.title")}
			result={useRyotQuery(trendingQuery)}
			tiles={({ trending }) =>
				trending.items.map((item) => ({
					item,
					key: item.id,
					aspect: mediaAspectOf(item.schemaSlug),
					isInMediaLibrary: item.isInMediaLibrary,
					overlay: <HomeTileBadge label={String(item.rank)} />,
				}))
			}
		/>
	);
}
