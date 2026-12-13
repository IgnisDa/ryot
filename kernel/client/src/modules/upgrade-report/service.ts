import type {
	UpgradeReport,
	UpgradeStatus,
} from "@ryot-io/contract/modules/upgrade-report/contract";
import { createRyotHostQuery } from "@ryot-io/plugin-client-sdk/react";

import type { AuthenticatedApiError } from "#/api/authenticated";
import { UpgradeReportApi } from "#/api/upgrade-report";
import { KernelHostServices } from "#/host-services";

export const upgradeReportQuery = createRyotHostQuery<
	{ readonly offset: number; readonly status: undefined | UpgradeStatus },
	UpgradeReport,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, hostServices }) =>
		hostServices.runtime.runSync(UpgradeReportApi).list(hostServices.scope, { query: input }),
	{ hostServices: KernelHostServices },
);
