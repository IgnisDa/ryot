import { useRyotViewport } from "@ryot-io/plugin-client-sdk/plugin";

import { TrendingRail } from "../../home/trending-rail";
import { useMediaMessages } from "../../messages";

export default function MediaTrendingSection() {
	const text = useMediaMessages();
	const { compact } = useRyotViewport();
	return (
		<TrendingRail
			compact={compact}
			placement={{ kind: "section", empty: text("home.trending.empty") }}
		/>
	);
}
