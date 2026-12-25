import type { Text } from "@ryot-io/i18n/text";
import clsx from "clsx";
import type { ComponentProps, ReactNode } from "react";

import { reportText, useReportBlock } from "./report";

const noticeTones = {
	info: { icon: "text-info", box: "bg-info-soft" },
	danger: { icon: "text-danger", box: "bg-danger-soft" },
	success: { icon: "text-success", box: "bg-success-soft" },
	warning: { icon: "text-warning", box: "bg-warning-soft" },
} as const;

export function Skeleton({ className, ...props }: ComponentProps<"div">) {
	return (
		<div
			aria-hidden="true"
			className={clsx(
				"animate-pulse rounded-sm bg-surface-2 motion-reduce:animate-none",
				className,
			)}
			{...props}
		/>
	);
}

export function Notice(props: {
	readonly icon?: ReactNode;
	readonly title?: ReactNode;
	readonly action?: ReactNode;
	readonly className?: string;
	readonly children?: ReactNode;
	readonly tone: keyof typeof noticeTones;
}) {
	const report = useReportBlock(() => ({
		kind: "text",
		lines: [reportText(props.title), reportText(props.children)].filter(Boolean),
	}));
	const tone = noticeTones[props.tone];
	return (
		<div
			ref={report}
			role={props.tone === "danger" ? "alert" : "status"}
			className={clsx(
				"flex items-start gap-2.5 rounded-md px-3 py-2.5 text-label text-text",
				tone.box,
				props.className,
			)}
		>
			{props.icon !== undefined && (
				<span aria-hidden="true" className={clsx("mt-px shrink-0", tone.icon)}>
					{props.icon}
				</span>
			)}
			<div className="flex min-w-0 flex-1 flex-wrap items-start gap-x-2.5 gap-y-2">
				<div className="min-w-0 flex-1 basis-56">
					{props.title !== undefined && <p className="font-semibold">{props.title}</p>}
					{props.children}
				</div>
				{props.action}
			</div>
		</div>
	);
}

export function EmptyState(props: {
	readonly title?: Text;
	readonly tone?: "danger";
	readonly icon?: ReactNode;
	readonly action?: ReactNode;
	readonly className?: string;
	readonly description?: ReactNode;
}) {
	const report = useReportBlock(() => ({
		kind: "text",
		title: props.title,
		lines: [reportText(props.description)].filter(Boolean),
	}));
	const danger = props.tone === "danger";
	return (
		<div
			ref={report}
			className={clsx("grid justify-items-center gap-1.5 px-4 py-10 text-center", props.className)}
		>
			{props.icon !== undefined && (
				<span aria-hidden="true" className="mb-1.5 flex text-text-muted">
					{props.icon}
				</span>
			)}
			{props.title !== undefined && (
				<p className="text-body font-semibold text-text">{props.title}</p>
			)}
			{props.description !== undefined && (
				<p
					role={danger ? "alert" : undefined}
					className={clsx("max-w-[44ch] text-label", danger ? "text-danger" : "text-text-muted")}
				>
					{props.description}
				</p>
			)}
			{props.action !== undefined && (
				<div className="mt-3 flex flex-wrap items-center justify-center gap-2">{props.action}</div>
			)}
		</div>
	);
}
