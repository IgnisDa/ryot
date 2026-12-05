import { useT } from "@ryot-app/i18n/react";
import { Badge } from "@ryot-app/plugin-ui-sdk";
import { AppIcon } from "@ryot-app/plugin-ui-sdk/icon";

import {
	type PresentedRunStatus,
	runStatusPill,
	type RunStatusTone,
} from "#/modules/ui/run/run-status";

const toneClassName: Record<RunStatusTone, string> = {
	info: "text-info",
	danger: "text-danger",
	success: "text-success",
	muted: "text-text-muted",
};

export function RunStatusPill(props: { readonly status: PresentedRunStatus }) {
	const t = useT();
	const pill = runStatusPill(props.status);
	return (
		<Badge variant="outline" className={toneClassName[pill.tone]}>
			<AppIcon size={12} name={pill.icon} />
			{t(pill.label)}
		</Badge>
	);
}

export function RunStatusGlyph(props: { readonly status: PresentedRunStatus }) {
	const t = useT();
	const pill = runStatusPill(props.status);
	return (
		<span role="img" className="shrink-0" aria-label={t(pill.label)}>
			<AppIcon size={16} name={pill.icon} className={toneClassName[pill.tone]} />
		</span>
	);
}
