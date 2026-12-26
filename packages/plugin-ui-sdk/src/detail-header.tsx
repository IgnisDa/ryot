import clsx from "clsx";
import type { ReactNode } from "react";

type DetailHeaderProps = {
	readonly title: ReactNode;
	readonly compact: boolean;
	readonly meta?: ReactNode;
	readonly media?: ReactNode;
	readonly status?: ReactNode;
	readonly className?: string;
	/** Media wider than it is tall: gets a wider column, and its own row in the compact layout. */
	readonly wideMedia?: boolean;
	readonly actions?: ReactNode;
	readonly children?: ReactNode;
	readonly headingLevel?: 1 | 2;
};

export function DetailHeader(props: DetailHeaderProps) {
	const Heading = props.headingLevel === 2 ? "h2" : "h1";
	const identity = (
		<div className="grid min-w-0 content-start gap-2">
			<Heading
				className={clsx(
					"font-display text-balance wrap-anywhere text-text",
					props.compact ? "text-title" : "text-display",
				)}
			>
				{props.title}
			</Heading>
			{props.meta === undefined ? null : (
				<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-label text-text-muted">
					{props.meta}
				</div>
			)}
			{props.status === undefined ? null : (
				<div className="flex flex-wrap items-center gap-2">{props.status}</div>
			)}
		</div>
	);
	const actions =
		props.actions === undefined ? null : (
			<div className="flex flex-wrap items-center gap-2">{props.actions}</div>
		);

	if (props.media === undefined) {
		return (
			<header className={clsx("grid gap-4", props.className)}>
				<div
					className={clsx(
						"flex gap-4",
						props.compact ? "flex-col" : "flex-wrap items-end justify-between",
					)}
				>
					{identity}
					{actions}
				</div>
				{props.children}
			</header>
		);
	}

	if (props.compact) {
		return (
			<header className={clsx("grid grid-cols-[minmax(0,1fr)] gap-4", props.className)}>
				<div className={clsx("flex gap-4", props.wideMedia === true ? "flex-col" : "items-end")}>
					<div className={props.wideMedia === true ? "w-full" : "w-28 shrink-0"}>{props.media}</div>
					{identity}
				</div>
				{props.children}
				{actions}
			</header>
		);
	}

	return (
		<header
			className={clsx(
				"grid gap-8",
				props.wideMedia === true
					? "grid-cols-[22rem_minmax(0,1fr)]"
					: "grid-cols-[12rem_minmax(0,1fr)]",
				props.className,
			)}
		>
			{props.media}
			<div className="grid min-w-0 content-start gap-4">
				{identity}
				{props.children}
				{actions}
			</div>
		</header>
	);
}
