import { useRequestEntityEnrichment } from "@ryot-io/plugin-client-sdk/react";
import { StatusMessage } from "@ryot-io/plugin-ui-sdk";

import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { useMediaMessages } from "../messages";

export type MediaEnrichmentOperation = "assets" | "population" | "translation";

export const useMediaEnrichment = (
	entityId: string,
	operation: MediaEnrichmentOperation,
	action: "retry" | "refresh",
) => {
	const mutation = useRequestEntityEnrichment();
	return {
		...mutation,
		submit: () => {
			mutation.mutate({ action, entityId, operation, packageId: PLUGIN_PACKAGE_ID });
		},
	};
};

/** Says that a refresh or retry could not be started, beside the control that asked for it. */
export function MediaEnrichmentError() {
	const text = useMediaMessages();
	return (
		<StatusMessage tone="error" className="text-label">
			{text("refresh.failed")}
		</StatusMessage>
	);
}
