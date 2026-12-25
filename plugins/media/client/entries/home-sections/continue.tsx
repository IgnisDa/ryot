import { useRyotViewport } from "@ryot-io/plugin-client-sdk/plugin";
import { useLocalToday, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";

import {
	ContinueRail,
	IN_PROGRESS,
	libraryStateQuery,
	NotStartedRail,
} from "../../home/continue-rail";

export default function MediaContinueSection() {
	const { compact } = useRyotViewport();
	return (
		<ContinueRail
			compact={compact}
			today={useLocalToday()}
			result={useRyotQuery(libraryStateQuery, IN_PROGRESS)}
			placement={{ kind: "section", empty: <NotStartedRail compact={compact} /> }}
		/>
	);
}
