import clsx from "clsx";
import type { ReactNode } from "react";

const toneClasses = { subtle: "text-text-subtle", accent: "text-accent-text" } as const;

export function Eyebrow(props: {
	readonly className?: string;
	readonly children: ReactNode;
	readonly as?: "p" | "h2" | "h3" | "span";
	readonly tone?: keyof typeof toneClasses;
}) {
	const Element = props.as ?? "span";
	return (
		<Element
			className={clsx(
				"truncate text-micro font-semibold tracking-wide uppercase",
				toneClasses[props.tone ?? "subtle"],
				props.className,
			)}
		>
			{props.children}
		</Element>
	);
}
