import type {
	UpgradeReport,
	UpgradeStatus,
} from "@ryot-io/contract/modules/upgrade-report/contract";
import {
	createRyotHostMutation,
	createRyotHostQuery,
	useRyotQuery,
} from "@ryot-io/plugin-client-sdk/react";

import type { AuthenticatedApiError } from "#/api/authenticated";
import { UpgradeReportApi } from "#/api/upgrade-report";
import { KernelHostServices } from "#/host-services";
import { ClientStorage } from "#/persistence/storage";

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

const summaryInput = { offset: 0, status: "attention" } as const;

export const useUpgradeSummary = () =>
	useRyotQuery(upgradeReportQuery, summaryInput, { refreshOnMutation: false });

export const upgradeRecordCount = (totals: UpgradeReport["totals"]) =>
	totals.attention + totals.omitted + totals.pending + totals.transferred;

export const upgradeNoticeDismissedQuery = createRyotHostQuery<
	void,
	boolean,
	KernelHostServices,
	never
>(
	({ hostServices }) =>
		hostServices.runtime.runSync(ClientStorage).getUpgradeNoticeDismissed(hostServices.scope),
	{ cancelOnUnmount: true, hostServices: KernelHostServices },
);

export const dismissUpgradeNoticeMutation = createRyotHostMutation<
	void,
	void,
	KernelHostServices,
	never
>(
	({ hostServices }) =>
		hostServices.runtime.runSync(ClientStorage).dismissUpgradeNotice(hostServices.scope),
	{ hostServices: KernelHostServices },
);
