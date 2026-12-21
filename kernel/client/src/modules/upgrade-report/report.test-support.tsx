import type { ContractRequest } from "@ryot-io/contract/client";
import type {
	UpgradeReport,
	UpgradeRow,
	UpgradeStatus,
} from "@ryot-io/contract/modules/upgrade-report/contract";
import { Effect, Layer } from "effect";
import type { ReactNode } from "react";

import { makeAuthenticatedApiStub } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { testMessage, testMessageCatalog } from "#/modules/i18n/provider.test-support";
import { clientStorageLayer } from "#/persistence/storage";

export type UpgradeListRequest = ContractRequest<"upgradeReport", "list">;

export const upgradeRow = (
	label: string,
	status: UpgradeStatus,
	overrides: Partial<Omit<UpgradeRow, "label" | "status">> = {},
): UpgradeRow => ({
	status,
	key: label,
	reason: null,
	remedy: null,
	entityId: null,
	label: testMessage(label),
	...overrides,
});

export const upgradeTotals = (
	totals: Partial<UpgradeReport["totals"]> = {},
): UpgradeReport["totals"] => ({ pending: 0, omitted: 0, attention: 0, transferred: 0, ...totals });

export const mountUpgradeScreen = (
	content: ReactNode,
	pages: (request: UpgradeListRequest) => UpgradeReport,
	storage = new Map<string, string>(),
) => {
	const requests: UpgradeListRequest[] = [];
	const view = mountHostedTestScreen(content, {
		query: () => Effect.die("unused"),
		catalogs: [
			testMessageCatalog(
				"Episode 1",
				"Episode 2",
				"Episode 3",
				"Morning run",
				"Provider is offline",
			),
		],
		layer: Layer.merge(
			makeAuthenticatedApiStub({
				upgradeReport: {
					list: (_scope, request) =>
						Effect.sync(() => {
							requests.push(request);
							return pages(request);
						}),
				},
			}),
			clientStorageLayer({
				getItem: (key) => storage.get(key) ?? null,
				removeItem: (key) => void storage.delete(key),
				get length() {
					return storage.size;
				},
				key: (index) => [...storage.keys()][index] ?? null,
				setItem: (key, value) => void storage.set(key, value),
			}),
		),
	});
	return { view, storage, requests };
};
