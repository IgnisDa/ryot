import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Button, Dialog } from "@ryot-io/plugin-ui-sdk";
import { Effect } from "effect";
import { useState } from "react";

import { ReleaseList } from "./release-list";
import { markReleaseNotesSeenMutation, unseenReleaseNotesQuery } from "./service";

export function WhatsNew() {
	const t = useT();
	const notes = useRyotQuery(unseenReleaseNotesQuery, {});
	const markSeen = useRyotMutation(markReleaseNotesSeenMutation);
	const [dismissed, setDismissed] = useState(false);
	const releases = notes.data?.releases ?? [];
	const newest = releases.at(0);
	if (dismissed || newest === undefined) {
		return null;
	}
	const close = () => {
		setDismissed(true);
		void Effect.runPromise(markSeen.mutateEffect(newest.version).pipe(Effect.ignore));
	};
	return (
		<Dialog
			size="lg"
			onClose={close}
			closeLabel={t(kernelMessage("common.action.close"))}
			title={t(kernelMessage("client.release-notes.title"))}
			footer={<Button onClick={close}>{t(kernelMessage("common.action.done"))}</Button>}
		>
			<ReleaseList releases={releases} />
		</Dialog>
	);
}
