import type { ReportEntityOutcome, ReportEntityRequest } from "@ryot-io/plugin-client-contract";

import { useHostScreenSession } from "#/modules/ui/host-screen-session";

import { ReportContentDialog } from "./report-dialog";

export function useReportEntityScreen() {
	const host = useHostScreenSession<ReportEntityRequest, ReportEntityOutcome>({
		kind: "cancelled",
	});
	const session = host.session;
	return {
		open: session !== null,
		onReportEntity: host.open,
		screen:
			session === null ? null : (
				<ReportContentDialog
					onClose={() => session.complete({ kind: "cancelled" })}
					subject={{ kind: "entity", entityId: session.request.entityId }}
					onSubmitted={(hidden) => session.complete({ hidden, kind: "submitted" })}
				/>
			),
	};
}
