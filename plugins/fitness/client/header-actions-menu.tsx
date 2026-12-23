import type { Text } from "@ryot-io/plugin-client-sdk/react";
import { useManageReminders } from "@ryot-io/plugin-client-sdk/react";
import { MenuButton, type MenuItem } from "@ryot-io/plugin-ui-sdk";

import { useFitnessMessages } from "./messages";

export function HeaderActionsMenu(props: {
	readonly label: Text;
	readonly entityId: string;
	readonly note?: Text | undefined;
	readonly items: ReadonlyArray<MenuItem>;
}) {
	const text = useFitnessMessages();
	const reminders = useManageReminders();
	return (
		<>
			<MenuButton
				trigger="toolbar"
				note={props.note}
				label={props.label}
				items={[
					{
						key: "reminders",
						disabled: reminders.isPending,
						label: text("client.header.reminders"),
						onSelect: () => reminders.mutate({ entityId: props.entityId }),
					},
					...props.items,
				]}
			/>
			{reminders.error === null ? null : (
				<span role="alert" className="text-label text-danger">
					{text("client.header.reminders-failed")}
				</span>
			)}
		</>
	);
}
