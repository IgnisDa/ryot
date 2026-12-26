import type {
	UpgradeReport,
	UpgradeStatus,
} from "@ryot-io/contract/modules/upgrade-report/contract";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";

import {
	defineKernelMutation,
	defineKernelQuery,
	type KernelOperationContext,
	runHostGroup,
} from "#/host-services";
import { ClientStorage } from "#/persistence/storage";

export const upgradeReportQuery = defineKernelQuery(
	({
		input,
		hostServices,
	}: KernelOperationContext<{
		readonly offset: number;
		readonly status: undefined | UpgradeStatus;
	}>) => runHostGroup(hostServices, "upgradeReport", (group) => group.list({ query: input })),
);

const summaryInput = { offset: 0, status: "attention" } as const;

export const useUpgradeSummary = () =>
	useRyotQuery(upgradeReportQuery, summaryInput, { refreshOnMutation: false });

export const upgradeRecordCount = (totals: UpgradeReport["totals"]) =>
	totals.attention + totals.omitted + totals.pending + totals.transferred;

export const upgradeNoticeDismissedQuery = defineKernelQuery(
	({ hostServices }) =>
		hostServices.runtime.runSync(ClientStorage).getUpgradeNoticeDismissed(hostServices.scope),
	{ cancelOnUnmount: true },
);

export const dismissUpgradeNoticeMutation = defineKernelMutation(({ hostServices }) =>
	hostServices.runtime.runSync(ClientStorage).dismissUpgradeNotice(hostServices.scope),
);
