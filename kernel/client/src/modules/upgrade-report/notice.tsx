import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { buttonClassName, IconButton, Notice } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Link } from "@tanstack/react-router";
import { Effect } from "effect";
import { useState } from "react";

import {
	dismissUpgradeNoticeMutation,
	upgradeNoticeDismissedQuery,
	upgradeRecordCount,
	useUpgradeSummary,
} from "./service";

export function UpgradeNotice() {
	const t = useT();
	const summary = useUpgradeSummary();
	const dismissed = useRyotQuery(upgradeNoticeDismissedQuery, undefined, {
		refreshOnMutation: false,
	});
	const dismiss = useRyotMutation(dismissUpgradeNoticeMutation);
	const [closed, setClosed] = useState(false);
	const totals = summary.data?.totals;
	if (
		closed ||
		dismissed.data !== false ||
		totals === undefined ||
		totals.pending > 0 ||
		upgradeRecordCount(totals) === 0
	) {
		return null;
	}
	const issues = totals.attention > 0;
	const close = () => {
		setClosed(true);
		void Effect.runPromise(dismiss.mutateEffect(undefined));
	};
	return (
		<Notice
			tone={issues ? "warning" : "success"}
			icon={<AppIcon name={issues ? "circle-alert" : "circle-check"} />}
			title={t(
				issues
					? kernelMessage("client.upgrade-report.notice.attention", { count: totals.attention })
					: kernelMessage("client.upgrade-report.notice.complete"),
			)}
			action={
				<div className="flex shrink-0 items-center gap-1">
					<Link
						to="/settings/upgrade-report"
						className={buttonClassName("secondary", "sm")}
						search={{ status: undefined, details: undefined }}
					>
						{t(kernelMessage("client.upgrade-report.notice.review"))}
					</Link>
					<IconButton
						size="sm"
						onClick={close}
						label={t(kernelMessage("client.upgrade-report.notice.dismiss"))}
					>
						<AppIcon name="x" />
					</IconButton>
				</div>
			}
		/>
	);
}
