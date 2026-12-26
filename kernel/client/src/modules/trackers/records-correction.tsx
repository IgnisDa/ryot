import type {
	TrackerAnswers,
	TrackerDefinition,
} from "@ryot-io/contract/modules/applications/trackers";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Skeleton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { useEffect, useEffectEvent } from "react";

import { type TrackerPageData, trackerPageQuery, type TrackerRecordEntry } from "./records-service";
import { trackerEditFailure } from "./service";

export type LatestVersion = {
	readonly definition: TrackerDefinition;
	readonly entry: null | TrackerRecordEntry;
};

export type EntryVersion = {
	readonly itemName: string;
	readonly occurredAt: string;
	readonly answers: TrackerAnswers;
};

export function LatestEntry(props: {
	readonly entryId: string;
	readonly definition: TrackerDefinition;
	readonly onFound: (latest: LatestVersion) => void;
}) {
	const t = useT();
	const query = useRyotQuery(
		trackerPageQuery,
		{ focusEntry: props.entryId, trackerId: props.definition.id },
		{ refreshOnMutation: false },
	);
	const gone = query.error !== null && trackerEditFailure(query.error).kind === "unavailable";
	const settle = useEffectEvent((page: undefined | TrackerPageData, deleted: boolean) => {
		if (page !== undefined) {
			props.onFound({
				definition: page.definition,
				entry: page.entries.find(({ id }) => id === props.entryId) ?? null,
			});
		} else if (deleted) {
			props.onFound({ entry: null, definition: props.definition });
		}
	});
	useEffect(() => settle(query.data, gone), [query.data, gone]);
	if (query.isError && !gone) {
		return (
			<StatusMessage
				tone="error"
				action={{ onClick: query.refetch, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.records.conflict.load-failed"))}
			</StatusMessage>
		);
	}
	return (
		<div
			role="status"
			className="grid gap-3"
			aria-label={t(kernelMessage("common.status.loading"))}
		>
			<Skeleton className="h-11 rounded-md" />
			<Skeleton className="h-24 rounded-md" />
		</div>
	);
}
