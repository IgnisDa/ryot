import type { Message } from "@ryot-io/i18n/message";
import { useRichText, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Collapse } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import type {
	AssistantStepStatus,
	AssistantTranscriptStep,
} from "@ryot-io/ryotql-recipes/assistant";
import clsx from "clsx";
import { useId, useState } from "react";

import { stepDetail, stepTitle } from "./presentation";

const spinning = "animate-spin text-accent-text motion-reduce:animate-none";
const statusIcons = {
	done: {
		name: "check",
		className: "text-success",
		label: kernelMessage("client.assistant.step-status.done"),
	},
	declined: {
		name: "x",
		className: "text-text-subtle",
		label: kernelMessage("client.assistant.approval.declined"),
	},
	running: {
		className: spinning,
		name: "loader-circle",
		label: kernelMessage("client.assistant.step-status.running"),
	},
	interrupted: {
		name: "square",
		className: "text-text-subtle",
		label: kernelMessage("client.assistant.turn.stopped"),
	},
	failed: {
		name: "circle-alert",
		className: "text-danger",
		label: kernelMessage("client.assistant.step-status.failed"),
	},
} as const satisfies Record<
	AssistantStepStatus,
	{ readonly name: string; readonly label: Message; readonly className: string }
>;

export function AssistantSteps(props: {
	readonly live: boolean;
	readonly summary: string;
	readonly steps: readonly AssistantTranscriptStep[];
}) {
	const [expanded, setExpanded] = useState(false);
	const listId = useId();
	const open = props.live || expanded;
	return (
		<div className="rounded-lg border border-border-card bg-surface text-label">
			<button
				type="button"
				aria-expanded={open}
				disabled={props.live}
				aria-controls={listId}
				onClick={() => setExpanded(!expanded)}
				className="flex w-full items-center gap-2 px-3 py-2 text-left text-text-muted"
			>
				<AppIcon
					size="sm"
					name={props.live ? "loader-circle" : "check"}
					className={props.live ? spinning : "text-success"}
				/>
				<span className="min-w-0 flex-1 truncate">{props.summary}</span>
				{props.live ? null : (
					<AppIcon
						size="sm"
						name="chevron-right"
						className={clsx(
							"text-text-subtle transition-transform motion-reduce:transition-none",
							open && "rotate-90",
						)}
					/>
				)}
			</button>
			<Collapse open={open}>
				<ol id={listId} className="border-t border-border px-3 py-1.5">
					{props.steps.map((step) => (
						<StepRow step={step} key={step.id} />
					))}
				</ol>
			</Collapse>
		</div>
	);
}

function StepRow(props: { readonly step: AssistantTranscriptStep }) {
	const { step } = props;
	const t = useT();
	const richText = useRichText(kernelMessage);
	const detail = stepDetail(step);
	const icon = step.kind === "reasoning" ? null : statusIcons[step.status];
	return (
		<li className="grid grid-cols-[1rem_minmax(0,1fr)] items-baseline gap-2 py-1">
			{icon === null ? (
				<AppIcon size="sm" name="lightbulb" className="text-text-subtle" />
			) : (
				<span className="flex">
					<AppIcon size="sm" name={icon.name} className={icon.className} />
					<span className="sr-only">{t(icon.label)}</span>
				</span>
			)}
			<div className="min-w-0">
				{detail === undefined ? (
					<span className="font-medium text-text">{t(stepTitle(step))}</span>
				) : (
					richText("client.assistant.step.with-detail", {
						detail: <span className="text-text-subtle">{detail}</span>,
						title: <span className="font-medium text-text">{t(stepTitle(step))}</span>,
					})
				)}
				{step.kind === "reasoning" ? (
					<p className="mt-1 whitespace-pre-wrap text-text-muted">{step.text}</p>
				) : null}
			</div>
		</li>
	);
}
