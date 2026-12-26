import { useRyotViewport } from "@ryot-io/plugin-client-sdk/plugin";

import { SuggestionsRail } from "../../home/suggestions-rail";
import { useMediaMessages } from "../../messages";

export default function MediaSuggestionsSection() {
	const text = useMediaMessages();
	const { compact } = useRyotViewport();
	return (
		<SuggestionsRail
			compact={compact}
			placement={{ kind: "section", empty: text("home.suggestions.empty") }}
		/>
	);
}
