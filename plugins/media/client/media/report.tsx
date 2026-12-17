import { useHostScreen, useRyot } from "@ryot-io/plugin-client-sdk/react";
import type { MenuItem } from "@ryot-io/plugin-ui-sdk";

import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { useMediaMessages } from "../messages";

export function useMediaReportItem(entityId: string): MenuItem {
	const text = useMediaMessages();
	const client = useRyot();
	const open = useHostScreen();
	return {
		key: "report",
		label: text("report.menu"),
		onSelect: () =>
			open(client.screens.reportEntity({ entityId }), (outcome) => {
				if (outcome.kind === "submitted" && outcome.hidden) {
					client.navigation.replace({
						path: "/",
						kind: "plugin-route",
						packageId: PLUGIN_PACKAGE_ID,
					});
				}
			}),
	};
}
