import { Card } from "@ryot-io/plugin-ui-sdk";
import clsx from "clsx";
import type { ReactNode } from "react";

const tones = { info: "bg-info-soft text-info", warning: "bg-warning-soft text-warning" } as const;

/** A pending request from the assistant; the thread's dock scrolls to it. */
export function AssistantRequestCard(props: {
	readonly label: string;
	readonly heading: string;
	readonly children: ReactNode;
	readonly tone: keyof typeof tones;
}) {
	return (
		<Card
			role="region"
			padding="none"
			aria-label={props.label}
			data-assistant-pending-approval=""
			className="overflow-hidden border-border-emphasis"
		>
			<p className={clsx("px-4 py-2 text-label font-medium", tones[props.tone])}>{props.heading}</p>
			{props.children}
		</Card>
	);
}
