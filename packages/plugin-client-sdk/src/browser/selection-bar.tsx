import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { DestructiveConfirmation, SelectionBar } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import type { EntityIdsResult } from "@ryot-io/ryotql-recipes/browse";
import { Effect } from "effect";
import { useEffect, useRef, useState } from "react";

import type { RyotClient } from "../client/client";
import type { RyotClientError } from "../client/errors";
import type { ViewFilter } from "../filters";
import { useRyot, useRyotSchedule } from "../queries/provider";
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

export type BrowserBulkAction = {
	readonly icon: string;
	readonly label: Message;
	readonly danger?: boolean | undefined;
	/** What is lost; set to have the person confirm the action first. */
	readonly warning?: Message | undefined;
	readonly run: (
		entityIds: readonly [string, ...string[]],
	) => Effect.Effect<boolean, RyotClientError>;
};

const extendAction = (
	t: (message: Message) => Text,
	input: {
		readonly hasMore: boolean;
		readonly selection: EntitySelection;
		readonly loadedIds: readonly string[];
		readonly onSelectMatching: () => void;
		readonly knownMatching: number | undefined;
		readonly selecting: ReturnType<typeof useEntitySelection>;
	},
) => {
	const { hasMore, selecting, loadedIds, knownMatching } = input;
	const allLoadedSelected = loadedIds.length > 0 && loadedIds.every(selecting.isSelected);
	if (input.selection.kind === "matching" || (allLoadedSelected && !hasMore)) {
		return { run: selecting.clear, label: t(kernelMessage("sdk.selection.clear")) };
	}
	if (hasMore) {
		return {
			run: () => {
				input.onSelectMatching();
				selecting.selectMatching();
			},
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
				run: () => selecting.selectIds(loadedIds),
				label: t(kernelMessage("sdk.selection.select-all", { count: loadedIds.length })),
			};
};

export function BrowserSelectionBar({
	source,
	hasMore,
	controls,
	selection,
	selecting,
	loadedIds,
	knownMatching,
	safeAreaBottom,
	onSelectMatching,
}: {
	readonly hasMore: boolean;
	readonly safeAreaBottom: number;
	readonly selection: EntitySelection;
	readonly onSelectMatching: () => void;
	readonly loadedIds: readonly string[];
	readonly source: BrowserSelectionSource;
	readonly controls: BrowserSelectionInput;
	readonly knownMatching: number | undefined;
	readonly selecting: ReturnType<typeof useEntitySelection>;
}) {
	const t = useT();
	const ryot = useRyot();
	const schedule = useRyotSchedule();
	const [status, setStatus] = useState<"failed" | "preparing">();
	const cancelRun = useRef<undefined | (() => void)>(undefined);
	useEffect(() => () => cancelRun.current?.(), []);
	const run = (action: BrowserBulkAction) => {
		setStatus("preparing");
		cancelRun.current = schedule.run(
			resolveSelection(selection, (after) => source.readIds(ryot, { ...controls, after })).pipe(
				Effect.tap(() => Effect.sync(() => setStatus(undefined))),
				Effect.flatMap(([first, ...rest]) =>
					first === undefined ? Effect.succeed(false) : action.run([first, ...rest]),
				),
				Effect.match({
					onFailure: () => setStatus("failed"),
					onSuccess: (completed) => {
						if (completed) {
							selecting.exit();
						}
					},
				}),
			),
			() => {
				cancelRun.current = undefined;
			},
		);
	};
	const [confirming, setConfirming] = useState<BrowserBulkAction>();
	const chosen = selectedCount(selection, hasMore ? knownMatching : loadedIds.length);
	let label = t(
		chosen === undefined
			? kernelMessage("sdk.selection.all-matching-selected")
			: kernelMessage("sdk.selection.selected-count", { count: chosen }),
	);
	if (status === "failed") {
		label = t(kernelMessage("sdk.selection.prepare-failed"));
	}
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
				disabled={chosen === 0}
				onExit={selecting.exit}
				safeAreaBottom={safeAreaBottom}
				busy={status === "preparing" ? t(kernelMessage("sdk.selection.preparing")) : undefined}
				extend={extendAction(t, {
					hasMore,
					selection,
					selecting,
					loadedIds,
					knownMatching,
					onSelectMatching,
				})}
				actions={source.actions.map((action) => ({
					danger: action.danger,
					label: t(action.label),
					icon: <AppIcon name={action.icon} />,
					run: () => (action.warning === undefined ? run(action) : setConfirming(action)),
				}))}
			/>
		</>
	);
}
