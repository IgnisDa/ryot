import { type Text, useRyotQuery, useUserPreferences } from "@ryot-io/plugin-client-sdk/react";
import type { TimeZone } from "@ryot-io/plugin-kit/schema";
import { Dialog, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import type { ReactNode, RefObject } from "react";

import type { MediaActivityLogContext } from "../../../shared/activity-log-recipes";
import { useMediaMessages } from "../../messages";
import { activityLogContextQuery } from "./queries";

/** Loads what a title's activity fields need, in the dialog that then shows them. */
export function ActivityContextDialog(props: {
	readonly title: Text;
	readonly entityId: string;
	readonly closeLabel: Text;
	readonly unavailable: Text;
	readonly onClose: () => void;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
	readonly children: (loaded: {
		readonly timeZone: TimeZone;
		readonly context: MediaActivityLogContext;
	}) => ReactNode;
}) {
	const text = useMediaMessages();
	const context = useRyotQuery(activityLogContextQuery, { entityId: props.entityId });
	const preferences = useUserPreferences();
	if (context.data !== undefined && context.data !== null && preferences.data !== undefined) {
		return props.children({ context: context.data, timeZone: preferences.data.timeZone });
	}
	const failed = context.data !== null && (context.isError || preferences.isError);
	let message = failed ? text("log.load.failed") : text("common.status.loading");
	if (context.data === null) {
		message = props.unavailable;
	}
	return (
		<Dialog
			title={props.title}
			onClose={props.onClose}
			closeLabel={props.closeLabel}
			triggerRef={props.triggerRef}
		>
			<StatusMessage
				tone={failed ? "error" : "pending"}
				action={
					failed
						? {
								label: text("common.action.try-again"),
								onClick: () => {
									context.refetch();
									preferences.refetch();
								},
							}
						: undefined
				}
			>
				{message}
			</StatusMessage>
		</Dialog>
	);
}
