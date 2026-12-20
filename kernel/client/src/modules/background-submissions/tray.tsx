import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { ActivityTray, type ActivityTrayEntry } from "@ryot-io/plugin-ui-sdk";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import { createContext, useContext, useSyncExternalStore } from "react";

import {
	type BackgroundSubmissionEntry,
	backgroundSubmissionStatus,
	type BackgroundSubmissionTray,
	isRetryable,
} from "#/modules/background-submissions/service";

export const BackgroundSubmissionsContext = createContext<null | BackgroundSubmissionTray>(null);

export const useBackgroundSubmissionTray = () => useContext(BackgroundSubmissionsContext);

const detail = (
	entry: BackgroundSubmissionEntry,
	t: (message: Message) => Text,
): Text | undefined => {
	const { state } = entry;
	if (
		state.status !== "failed" ||
		state.reason === "operation-failed" ||
		state.reason === "read-only-frame"
	) {
		return undefined;
	}
	if (state.reason === "operation-rejected") {
		return t(state.message);
	}
	if (state.reason === "app-updated") {
		return t(
			entry.transportSeen
				? kernelMessage("client.background-submissions.reload-may-have-saved")
				: kernelMessage("client.background-submissions.reload-not-saved"),
		);
	}
	return t(kernelMessage("client.background-submissions.retry-may-have-saved"));
};

const tones = {
	failed: "error",
	pending: "pending",
	succeeded: "success",
} as const satisfies Record<
	BackgroundSubmissionEntry["state"]["status"],
	ActivityTrayEntry["tone"]
>;

export function BackgroundSubmissionTrayView(props: {
	readonly compact: boolean;
	readonly onReload: () => void;
	readonly safeAreaBottom: number;
	readonly catalog: PluginClientCatalog;
	readonly entries: readonly ActivityTrayEntry[];
}) {
	const tray = useBackgroundSubmissionTray();
	return tray === null ? null : <TrayEntries {...props} tray={tray} />;
}

export function backgroundSubmissionTrayEntry(options: {
	readonly onReload: () => void;
	readonly catalog: PluginClientCatalog;
	readonly t: (message: Message) => Text;
	readonly tray: BackgroundSubmissionTray;
	readonly entry: BackgroundSubmissionEntry;
}): ActivityTrayEntry {
	const { tray, entry, catalog } = options;
	const { state } = entry;
	const installed = catalog.some(({ installationId }) => installationId === entry.installationId);
	let action: ActivityTrayEntry["action"];
	if (state.status === "failed" && state.reason === "app-updated") {
		action = { onClick: options.onReload, label: options.t(kernelMessage("common.action.reload")) };
	} else if (isRetryable(state) && installed) {
		action = {
			onClick: () => tray.retry(entry.id, catalog),
			label: options.t(kernelMessage("common.action.try-again")),
		};
	}
	return {
		action,
		id: entry.id,
		title: options.t(entry.label),
		tone: tones[entry.state.status],
		detail: detail(entry, options.t),
		source: options.t(entry.pluginName),
		status: options.t(backgroundSubmissionStatus(entry)),
		onDismiss: state.status === "pending" ? undefined : () => tray.dismiss(entry.id),
	};
}

function TrayEntries(props: {
	readonly compact: boolean;
	readonly onReload: () => void;
	readonly safeAreaBottom: number;
	readonly catalog: PluginClientCatalog;
	readonly tray: BackgroundSubmissionTray;
	readonly entries: readonly ActivityTrayEntry[];
}) {
	const { tray } = props;
	const t = useT();
	const snapshot = useSyncExternalStore(tray.subscribe, tray.getSnapshot, tray.getSnapshot);
	return (
		<ActivityTray
			compact={props.compact}
			safeAreaBottom={props.safeAreaBottom}
			label={t(kernelMessage("client.background-submissions.tray-label"))}
			announcement={snapshot.announcement === undefined ? "" : t(snapshot.announcement)}
			entries={[
				...props.entries,
				...snapshot.entries.map((entry) =>
					backgroundSubmissionTrayEntry({
						t,
						tray,
						entry,
						catalog: props.catalog,
						onReload: props.onReload,
					}),
				),
			]}
		/>
	);
}
