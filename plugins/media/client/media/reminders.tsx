import { useManageReminders } from "@ryot-app/plugin-client-sdk/react";
import type { MenuItem } from "@ryot-app/plugin-ui-sdk";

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
				<span role="alert" className="text-xs text-danger">
					{text("reminders.failed")}
				</span>
			),
	};
}
