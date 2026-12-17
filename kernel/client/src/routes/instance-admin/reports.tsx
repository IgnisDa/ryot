import { createFileRoute } from "@tanstack/react-router";

import { useInstanceAdmin } from "#/modules/instance-admin/context";
import { ContentReportsView } from "#/modules/instance-admin/reports-view";
import { InstanceAdminService } from "#/modules/instance-admin/service";

export const Route = createFileRoute("/instance-admin/reports")({
	component: InstanceAdminReports,
});

function InstanceAdminReports() {
	const { runtime } = Route.useRouteContext();
	const { sessionId, unauthorized } = useInstanceAdmin();
	const service = runtime.runSync(InstanceAdminService);
	return (
		<ContentReportsView
			unauthorized={unauthorized}
			load={(after) => service.listContentReports(sessionId, after)}
			review={(reportId, body) => service.reviewContentReport(sessionId, reportId, body)}
		/>
	);
}
