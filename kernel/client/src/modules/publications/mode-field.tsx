import type { PublicationMode } from "@ryot-io/contract/modules/publications/schemas";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Select } from "@ryot-io/plugin-ui-sdk";

import { selectIcons } from "#/modules/ui/select-icons";

export function PublicationModeField(props: {
	readonly value: PublicationMode;
	readonly onChange: (mode: PublicationMode) => void;
}) {
	const t = useT();
	return (
		<div className="grid gap-2">
			<Select
				value={props.value}
				{...selectIcons}
				label={t(kernelMessage("client.publications.mode.label"))}
				onChange={(value) => props.onChange(value === "snapshot" ? "snapshot" : "live")}
				choices={[
					{ value: "live", label: t(kernelMessage("client.publications.mode.live")) },
					{ value: "snapshot", label: t(kernelMessage("client.publications.mode.snapshot")) },
				]}
			/>
			<p className="text-body text-text-muted">
				{t(
					props.value === "live"
						? kernelMessage("client.publications.mode.live-detail")
						: kernelMessage("client.publications.mode.snapshot-detail"),
				)}
			</p>
		</div>
	);
}
