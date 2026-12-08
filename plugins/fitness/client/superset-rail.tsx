import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import type { ReactNode } from "react";

import { supersetColorVariable } from "./group-colors";

export function SupersetRail(props: {
	readonly name: string;
	readonly color: string;
	readonly note: ReactNode;
	readonly className?: string;
	readonly children: ReactNode;
}) {
	return (
		<section
			aria-label={props.name}
			className={clsx("relative grid gap-2 pl-3.5", props.className)}
		>
			<span
				aria-hidden="true"
				style={{ backgroundColor: supersetColorVariable(props.color) }}
				className="absolute top-8 bottom-1.5 left-0.5 w-0.75 rounded-pill"
			/>
			<div className="flex min-h-7 flex-wrap items-center gap-x-2 font-ui text-label">
				<span className="inline-flex items-center gap-1.5 font-semibold text-text">
					<AppIcon size="xs" name="link" />
					{props.name}
				</span>
				<span className="text-text-muted">{props.note}</span>
			</div>
			{props.children}
		</section>
	);
}
