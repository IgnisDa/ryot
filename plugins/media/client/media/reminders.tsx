import { useManageReminders } from "@ryot-io/plugin-client-sdk/react";
import type { MenuItem } from "@ryot-io/plugin-ui-sdk";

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
				<span role="alert" className="text-label text-danger">
					{text("reminders.failed")}
				</span>
			),
	};
}
