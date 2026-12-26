import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Button, Dialog, Skeleton } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { useState } from "react";

import { UsagePlaceContext } from "#/modules/analytics/place";
import { arrangementQuery } from "#/modules/applications/service";

import { DailyActions, dailyActions } from "./daily-actions";
import { useHomeProfile } from "./profile";
import { homeQuery } from "./service";

export function HomeLogButton(props: {
	readonly readOnly: boolean;
	readonly onAddShortcut: () => void;
}) {
	const t = useT();
	const arrangement = useRyotQuery(arrangementQuery);
	const home = useRyotQuery(homeQuery);
	const { start, readOnly, isPending } = useHomeProfile(props.readOnly);
	const [logging, setLogging] = useState(false);
	if (readOnly || start === "session" || start === "photos") {
		return null;
	}
	if (isPending || arrangement.isPending || home.isPending) {
		return <Skeleton className="h-8 w-20 rounded-pill" />;
	}
	const actions = arrangement.data === undefined ? [] : dailyActions(arrangement.data);
	const numeric = home.data?.actions ?? [];
	if (actions.length === 0 && numeric.length === 0) {
		return null;
	}
	return (
		<>
			<Button size="sm" onClick={() => setLogging(true)}>
				<AppIcon size="sm" name="plus" />
				{t(kernelMessage("client.home.journal.log"))}
			</Button>
			{logging ? (
				<UsagePlaceContext value="log">
					<Dialog
						onClose={() => setLogging(false)}
						title={t(kernelMessage("client.home.journal.log"))}
						closeLabel={t(kernelMessage("common.action.close"))}
					>
						<div className="grid gap-3">
							<DailyActions numeric={numeric} actions={actions} />
							{numeric.length === 0 ? null : (
								<Button
									size="sm"
									variant="ghost"
									className="justify-self-start"
									onClick={() => {
										setLogging(false);
										props.onAddShortcut();
									}}
								>
									<AppIcon size="sm" name="plus" />
									{t(kernelMessage("client.home.add.title"))}
								</Button>
							)}
						</div>
					</Dialog>
				</UsagePlaceContext>
			) : null}
		</>
	);
}
