import type { releaseNoteSections } from "@ryot-io/contract/modules/release-notes/schemas";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyot, useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Button, Dialog } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { MarkdownDocument } from "@ryot-io/plugin-ui-sdk/markdown";
import { Effect } from "effect";
import { useState } from "react";

import { markReleaseNotesSeenMutation, unseenReleaseNotesQuery } from "./service";

const sectionTitles: Record<(typeof releaseNoteSections)[number], Message> = {
	fix: kernelMessage("client.release-notes.section.fix"),
	feature: kernelMessage("client.release-notes.section.feature"),
	security: kernelMessage("client.release-notes.section.security"),
	breaking: kernelMessage("client.release-notes.section.breaking"),
	developers: kernelMessage("client.release-notes.section.developers"),
	deprecation: kernelMessage("client.release-notes.section.deprecation"),
	"after-upgrade": kernelMessage("client.release-notes.section.after-upgrade"),
	"before-upgrade": kernelMessage("client.release-notes.section.before-upgrade"),
};

export function WhatsNew() {
	const t = useT();
	const ryot = useRyot();
	const notes = useRyotQuery(unseenReleaseNotesQuery, {});
	const markSeen = useRyotMutation(markReleaseNotesSeenMutation);
	const [dismissed, setDismissed] = useState(false);
	const releases = notes.data?.releases ?? [];
	const newest = releases.at(0);
	if (dismissed || newest === undefined) {
		return null;
	}
	const openLink = (url: string) =>
		void Effect.runPromise(ryot.links.open({ url }).pipe(Effect.ignore));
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
			<div className="grid gap-6">
				{releases.map((release) => (
					<section key={release.version} className="grid gap-3">
						<h3 className="text-heading font-semibold text-text">
							{t(kernelMessage("client.release-notes.version", { version: release.version }))}
						</h3>
						{release.intro.length > 0 && (
							<MarkdownDocument text={release.intro} onOpenLink={openLink} />
						)}
						{release.sections.map(({ section, entries }) => (
							<div key={section} className="grid gap-1.5">
								<h4 className="text-label font-semibold text-text-muted">
									{t(sectionTitles[section])}
								</h4>
								<ul className="grid list-disc gap-1.5 ps-5 text-body text-text">
									{entries.map((entry) => (
										<li key={entry}>
											<MarkdownDocument text={entry} onOpenLink={openLink} />
										</li>
									))}
								</ul>
							</div>
						))}
					</section>
				))}
				<a
					target="_blank"
					rel="noreferrer"
					href="https://docs.ryot.io/changelog.html"
					className="flex items-center gap-1.5 justify-self-start py-1 text-body font-medium text-accent-text"
				>
					{t(kernelMessage("client.release-notes.changelog"))}
					<AppIcon size="sm" name="external-link" />
				</a>
			</div>
		</Dialog>
	);
}
