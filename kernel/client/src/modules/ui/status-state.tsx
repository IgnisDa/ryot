import type { Text } from "@ryot-io/i18n/text";
import clsx from "clsx";
import type { ReactNode } from "react";

type StatusStateProps = {
	readonly title?: Text;
	readonly detail?: Text;
	readonly icon?: ReactNode;
	readonly action?: ReactNode;
	readonly className?: string;
	readonly detailTone?: "danger" | "default";
};

export function StatusState(props: StatusStateProps) {
	return (
		<div className={clsx("flex flex-col items-center justify-center gap-3 px-6", props.className)}>
			{props.icon}
			{props.title === undefined ? null : (
				<p className="text-center text-body font-medium text-text">{props.title}</p>
			)}
			{props.detail === undefined ? null : (
				<p
					role={props.detailTone === "danger" ? "alert" : "status"}
					className={clsx(
						"max-w-xl text-center text-body",
						props.detailTone === "danger" ? "text-danger" : "text-text-muted",
					)}
				>
					{props.detail}
				</p>
			)}
			{props.action}
		</div>
	);
}
