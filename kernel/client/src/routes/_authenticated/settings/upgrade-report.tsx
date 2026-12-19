import { UpgradeStatus } from "@ryot-io/contract/modules/upgrade-report/contract";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createFileRoute } from "@tanstack/react-router";
import { Schema } from "effect";

import { SettingsFrame } from "#/modules/settings/settings-frame";
import { UpgradeReportScreen } from "#/modules/upgrade-report/report";

const isUpgradeStatus = Schema.is(UpgradeStatus);

export const Route = createFileRoute("/_authenticated/settings/upgrade-report")({
	component: UpgradeReportRoute,
	validateSearch: (search) => ({
		details: search.details === true ? true : undefined,
		status: isUpgradeStatus(search.status) ? search.status : undefined,
	}),
});

function UpgradeReportRoute() {
	const t = useT();
	const navigate = Route.useNavigate();
	const { status, details } = Route.useSearch();
	return (
		<SettingsFrame
			title={t(kernelMessage("client.settings.section.upgrade-report"))}
			backFallbackHref={details === true ? "/settings/upgrade-report" : "/settings"}
		>
			<UpgradeReportScreen
				status={status}
				details={details === true}
				onShowDetails={(next) => void navigate({ search: { status: next, details: true } })}
				onStatusChange={(next) =>
					void navigate({ replace: true, search: { status: next, details: true } })
				}
			/>
		</SettingsFrame>
	);
}
