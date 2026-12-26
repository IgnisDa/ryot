import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { DestructiveConfirmation, SelectionBar } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import type { EntityIdsResult } from "@ryot-io/ryotql-recipes/browse";
import type { Effect } from "effect";
import { useState } from "react";

import type { RyotClient } from "../client/client";
import type { ViewFilter } from "../filters";
import { useRyot } from "../queries/provider";
import type { BrowserBulkAction, BulkRunStatus, useBulkRun } from "./bulk-run";
import {
	type EntitySelection,
	resolveSelection,
	selectedCount,
	type useEntitySelection,
} from "./selection";

export type BrowserSelectionInput = {
	readonly searchText: string;
	readonly filter: null | ViewFilter;
};

export type BrowserSelectionSource = {
	readonly actions: readonly BrowserBulkAction[];
	readonly readIds: (
		client: RyotClient,
		input: BrowserSelectionInput & { readonly after: string | undefined },
	) => Effect.Effect<EntityIdsResult, Error>;
};

const extendAction = (
	t: (message: Message) => Text,
	input: {
		readonly hasMore: boolean;
		readonly selection: EntitySelection;
		readonly loadedIds: readonly string[];
		readonly knownMatching: number | undefined;
		readonly bulkRun: ReturnType<typeof useBulkRun>;
		readonly selecting: ReturnType<typeof useEntitySelection>;
	},
) => {
	const { hasMore, bulkRun, selecting, loadedIds, knownMatching } = input;
	const allLoadedSelected = loadedIds.length > 0 && loadedIds.every(selecting.isSelected);
	if (input.selection.kind === "matching" || (allLoadedSelected && !hasMore)) {
		return {
			run: () => bulkRun.reselect(selecting.clear),
			label: t(kernelMessage("sdk.selection.clear")),
		};
	}
	if (hasMore) {
		return {
			run: () => bulkRun.reselect(selecting.selectMatching),
			label: t(
				knownMatching === undefined
					? kernelMessage("sdk.selection.select-matching")
					: kernelMessage("sdk.selection.select-all", { count: knownMatching }),
			),
		};
	}
	return loadedIds.length === 0
		? undefined
		: {
				run: () => bulkRun.reselect(() => selecting.selectIds(loadedIds)),
				label: t(kernelMessage("sdk.selection.select-all", { count: loadedIds.length })),
			};
};

const statusLabel = (status: undefined | BulkRunStatus) => {
	if (status?.phase === "preparing") {
		return kernelMessage("sdk.selection.preparing");
	}
	if (status?.phase === "writing") {
		return kernelMessage("sdk.selection.progress", {
			total: status.total,
			finished: status.finished,
		});
	}
	if (status?.phase !== "failed") {
		return undefined;
	}
	if (!status.prepared) {
		return kernelMessage("sdk.selection.prepare-failed");
	}
	return status.progress === undefined || status.progress.finished === 0
		? kernelMessage("sdk.selection.failed")
		: kernelMessage("sdk.selection.partly-failed", status.progress);
};

export function BrowserSelectionBar({
	source,
	hasMore,
	bulkRun,
	controls,
	selection,
	selecting,
	loadedIds,
	knownMatching,
	safeAreaBottom,
}: {
	readonly hasMore: boolean;
	readonly safeAreaBottom: number;
	readonly selection: EntitySelection;
	readonly loadedIds: readonly string[];
	readonly source: BrowserSelectionSource;
	readonly controls: BrowserSelectionInput;
	readonly knownMatching: number | undefined;
	readonly bulkRun: ReturnType<typeof useBulkRun>;
	readonly selecting: ReturnType<typeof useEntitySelection>;
}) {
	const t = useT();
	const ryot = useRyot();
	const { status } = bulkRun;
	const run = (action: BrowserBulkAction) =>
		bulkRun.start(
			action,
			resolveSelection(selection, (after) => source.readIds(ryot, { ...controls, after })),
		);
	const [confirming, setConfirming] = useState<BrowserBulkAction>();
	const chosen = selectedCount(selection, hasMore ? knownMatching : loadedIds.length);
	const label = t(
		statusLabel(status) ??
			(chosen === undefined
				? kernelMessage("sdk.selection.all-matching-selected")
				: kernelMessage("sdk.selection.selected-count", { count: chosen })),
	);
	const failed = status?.phase === "failed";
	return (
		<>
			{confirming?.warning === undefined ? null : (
				<DestructiveConfirmation
					title={t(confirming.label)}
					detail={t(confirming.warning)}
					actionLabel={t(confirming.label)}
					onClose={() => setConfirming(undefined)}
					onConfirm={() => {
						setConfirming(undefined);
						run(confirming);
					}}
				/>
			)}
			<SelectionBar
				label={label}
				onExit={bulkRun.exit}
				safeAreaBottom={safeAreaBottom}
				disabled={chosen === 0 && !failed}
				exitDisabled={status?.phase === "writing"}
				busy={status === undefined || failed ? undefined : label}
				extend={extendAction(t, {
					hasMore,
					bulkRun,
					selection,
					selecting,
					loadedIds,
					knownMatching,
				})}
				actions={
					failed
						? [{ run: bulkRun.retry, label: t(kernelMessage("common.action.try-again")) }]
						: source.actions.map((action) => ({
								danger: action.danger,
								label: t(action.label),
								icon: <AppIcon name={action.icon} />,
								run: () => (action.warning === undefined ? run(action) : setConfirming(action)),
							}))
				}
			/>
		</>
	);
}
