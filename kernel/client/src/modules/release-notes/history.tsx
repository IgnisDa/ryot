import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { EmptyState, StatusMessage } from "@ryot-io/plugin-ui-sdk";

import { ReleaseList } from "./release-list";
import { releaseNotesQuery } from "./service";

export function ReleaseHistory() {
	const t = useT();
	const notes = useRyotQuery(releaseNotesQuery, {});
	if (notes.isError) {
		return (
			<StatusMessage
				tone="error"
				action={{ onClick: notes.refetch, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.release-notes.load-failed"))}
			</StatusMessage>
		);
	}
	if (notes.data === undefined) {
		return null;
	}
	return notes.data.releases.length === 0 ? (
		<EmptyState title={t(kernelMessage("client.release-notes.empty"))} />
	) : (
		<ReleaseList releases={notes.data.releases} />
	);
}
