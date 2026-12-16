import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Card } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import type { AssistantTranscriptEntry } from "@ryot-io/ryotql-recipes/assistant";
import clsx from "clsx";

const marks = {
	completed: { icon: "check", tone: "text-success" },
	pending: { icon: "square", tone: "text-text-muted" },
	in_progress: { icon: "arrow-right", tone: "text-accent-text" },
} as const;

export function AssistantTodo(props: {
	readonly items: Extract<AssistantTranscriptEntry, { readonly kind: "todo" }>["items"];
}) {
	const t = useT();
	return (
		<Card padding="none" className="px-3 py-2">
			<ul className="grid gap-1.5" aria-label={t(kernelMessage("client.assistant.todo.label"))}>
				{props.items.map((item) => (
					<li key={item.content} className="flex items-start gap-2 text-label">
						<AppIcon
							size="sm"
							name={marks[item.status].icon}
							className={clsx("mt-0.5", marks[item.status].tone)}
						/>
						<span
							className={clsx(
								item.status === "completed" ? "text-text-muted line-through" : "text-text",
								item.status === "in_progress" && "font-medium",
							)}
						>
							{item.content}
						</span>
					</li>
				))}
			</ul>
		</Card>
	);
}
