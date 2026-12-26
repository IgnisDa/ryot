import { deviceTimeZone } from "@ryot-io/contract/schema/time-zone";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Button, Notice, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";

import { homeAccountQuery, settleTimeZoneMutation } from "./account-service";

/** Asks once whether an upgraded account, which took the server's zone, should use this device's. */
export function TimeZoneNotice() {
	const t = useT();
	const account = useRyotQuery(homeAccountQuery);
	const settle = useRyotMutation(settleTimeZoneMutation);
	const device = deviceTimeZone();
	const current = account.data?.preferences.reportingTimeZone;
	if (current === undefined || current === device || account.data?.timeZoneAssumed !== true) {
		return null;
	}
	return (
		<Notice
			tone="info"
			icon={<AppIcon name="clock" />}
			title={t(kernelMessage("client.home.time-zone.title", { zone: device }))}
			action={
				<div className="flex flex-wrap gap-2">
					<Button size="sm" loading={settle.isPending} onClick={() => settle.mutate(device)}>
						{t(kernelMessage("client.home.time-zone.use", { zone: device }))}
					</Button>
					<Button
						size="sm"
						variant="secondary"
						disabled={settle.isPending}
						onClick={() => settle.mutate(current)}
					>
						{t(kernelMessage("client.home.time-zone.keep", { zone: current }))}
					</Button>
				</div>
			}
		>
			<p>{t(kernelMessage("client.home.time-zone.detail", { zone: current }))}</p>
			{settle.error === null ? null : (
				<StatusMessage tone="error">
					{t(kernelMessage("settings.preferences.save-failed"))}
				</StatusMessage>
			)}
		</Notice>
	);
}
