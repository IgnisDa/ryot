import { useRyotViewport } from "@ryot-io/plugin-client-sdk/plugin";
import { useLocalToday, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";

import { ContinueRail, IN_PROGRESS, libraryStateQuery } from "../../home/continue-rail";
import { useMediaMessages } from "../../messages";

export default function MediaContinueSection() {
	const text = useMediaMessages();
	const { compact } = useRyotViewport();
	return (
		<ContinueRail
			compact={compact}
			today={useLocalToday()}
			result={useRyotQuery(libraryStateQuery, IN_PROGRESS)}
			placement={{ kind: "section", empty: text("home.continue.empty") }}
		/>
	);
}
