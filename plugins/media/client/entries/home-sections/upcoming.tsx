import { useRyotViewport } from "@ryot-io/plugin-client-sdk/plugin";

import { UpcomingSection } from "../../home/upcoming-rail";
import { useLocalToday } from "../../home/use-local-today";
import { useMediaMessages } from "../../messages";

export default function MediaUpcomingSection() {
	const text = useMediaMessages();
	const { compact } = useRyotViewport();
	return (
		<UpcomingSection
			compact={compact}
			today={useLocalToday()}
			placement={{ kind: "section", empty: text("home.upcoming.empty") }}
		/>
	);
}
