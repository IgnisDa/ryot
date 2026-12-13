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
		status: isUpgradeStatus(search.status) ? search.status : undefined,
	}),
});

function UpgradeReportRoute() {
	const t = useT();
	const navigate = Route.useNavigate();
	const { status } = Route.useSearch();
	return (
		<SettingsFrame
			backFallbackHref="/settings"
			title={t(kernelMessage("client.settings.section.upgrade-report"))}
		>
			<UpgradeReportScreen
				status={status}
				onStatusChange={(next) => void navigate({ replace: true, search: { status: next } })}
			/>
		</SettingsFrame>
	);
}
