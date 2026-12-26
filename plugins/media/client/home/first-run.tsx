import { PluginLink } from "@ryot-io/plugin-client-sdk/plugin";
import { buttonClassName, EmptyState } from "@ryot-io/plugin-ui-sdk";

import { useMediaMessages } from "../messages";

export function FirstRun() {
	const text = useMediaMessages();
	return (
		<EmptyState
			title={text("home.first-run.title")}
			description={text("home.first-run.description")}
			action={
				<PluginLink
					className={buttonClassName("primary", "md")}
					to={{ kind: "kernel-page", page: "import-data" }}
				>
					{text("home.first-run.import")}
				</PluginLink>
			}
		/>
	);
}
