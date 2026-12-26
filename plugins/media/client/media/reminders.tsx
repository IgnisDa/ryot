import { useManageReminders } from "@ryot-io/plugin-client-sdk/react";
import { type MenuItem, StatusMessage } from "@ryot-io/plugin-ui-sdk";

import { useMediaMessages } from "../messages";

export function useMediaReminders(props: {
	readonly entityId: string;
	readonly parentEntityId?: string;
}) {
	const text = useMediaMessages();
	const mutation = useManageReminders();
	const item: MenuItem = {
		key: "reminders",
		disabled: mutation.isPending,
		label: text("reminders.menu"),
		onSelect: () => mutation.mutate(props),
	};
	return {
		item,
		error:
			mutation.error === null ? null : (
				<StatusMessage tone="error" className="text-label">
					{text("reminders.failed")}
				</StatusMessage>
			),
	};
}
