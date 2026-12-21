import { useMessages, useStampedMessages } from "@ryot-io/plugin-client-sdk/react";
import { PluginScreenFrame } from "@ryot-io/plugin-client-sdk/screen";
import { EmptyState } from "@ryot-io/plugin-ui-sdk";

import { catalogMessage } from "../../shared/messages.generated";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";

export default function Home() {
	const text = useMessages(PLUGIN_PACKAGE_ID, catalogMessage);
	const message = useStampedMessages(PLUGIN_PACKAGE_ID, catalogMessage);
	return (
		<PluginScreenFrame title={message("plugin.name")}>
			<EmptyState title={text("home.empty")} />
		</PluginScreenFrame>
	);
}
