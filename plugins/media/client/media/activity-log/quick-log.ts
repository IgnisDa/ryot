import { useBackgroundSubmission, useRyotQuery } from "@ryot-app/plugin-client-sdk/react";

import { activityLogContextQuery, logActivitySubmission } from "./queries";

export function useQuickLog(entityId: string) {
	const context = useRyotQuery(activityLogContextQuery, { entityId });
	const log = useBackgroundSubmission(logActivitySubmission);
	return {
		log,
		context: context.data,
		locked: log.state.status === "sending" || log.state.status === "accepted",
	};
}
