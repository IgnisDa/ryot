import type { TrackerDefinition } from "@ryot-io/contract/modules/applications/trackers";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { RyotQueryResult } from "@ryot-io/plugin-client-sdk/react";
import { buttonClassName, Skeleton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";

import { useShellChrome } from "#/modules/shell/authenticated-shell-context";
import { StatusState } from "#/modules/ui/status-state";

export function TrackerMissing() {
	const t = useT();
	return (
		<StatusState
			className="py-10"
			title={t(kernelMessage("client.trackers.not-found"))}
			icon={<AppIcon size="xl" name="search-x" className="text-text-muted" />}
			action={
				<Link to="/trackers" className={buttonClassName("secondary", "md")}>
					{t(kernelMessage("client.trackers.all"))}
				</Link>
			}
		/>
	);
}

export function useLeaveTrackerEditor() {
	const router = useRouter();
	const navigate = useNavigate();
	const { onBack } = useShellChrome();
	return {
		saved: (trackerId: string) =>
			void navigate({ replace: true, params: { trackerId }, to: "/trackers/$trackerId" }),
		cancel: () => {
			if (router.history.canGoBack()) {
				onBack();
			} else {
				void navigate({ replace: true, to: "/trackers" });
			}
		},
	};
}

export function TrackerCatalogState(props: {
	readonly query: RyotQueryResult<readonly TrackerDefinition[]>;
}) {
	const t = useT();
	if (props.query.isError) {
		return (
			<StatusMessage
				tone="error"
				action={{
					onClick: props.query.refetch,
					label: t(kernelMessage("common.action.try-again")),
				}}
			>
				{t(kernelMessage("client.trackers.load-failed"))}
			</StatusMessage>
		);
	}
	return (
		<div role="status" className="grid gap-4">
			<span className="sr-only">{t(kernelMessage("client.trackers.loading"))}</span>
			<Skeleton className="h-9 w-full" />
			<Skeleton className="h-32 w-full rounded-lg" />
		</div>
	);
}
