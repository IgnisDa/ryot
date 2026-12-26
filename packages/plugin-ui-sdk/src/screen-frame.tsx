import type { Text } from "@ryot-io/i18n/text";
import clsx from "clsx";
import { type ComponentProps, type ReactNode, type RefObject, useEffect, useState } from "react";

import { AppIcon } from "./icon";

export const SCREEN_BAR_HEIGHT = 54;

type ScreenBarButtonProps = ComponentProps<"button"> & { readonly label: Text };

type ScreenFrameProps = {
	readonly meta?: ReactNode;
	readonly compact: boolean;
	readonly title: null | Text;
	readonly children: ReactNode;
	readonly leading?: ReactNode;
	readonly actions?: ReactNode;
	readonly safeAreaTop: number;
	readonly searchRow?: ReactNode;
	readonly barActions?: ReactNode;
	readonly titleIcon?: string | undefined;
	readonly hideTitle?: boolean | undefined;
	readonly scrollRootRef: RefObject<null | HTMLElement>;
	/** The centred column that holds the title and content; `full` takes the whole screen. */
	readonly width?: "full" | "wide" | undefined | "readable";
	readonly hero?: undefined | { readonly height: number; readonly node: ReactNode };
};

const columnClasses = { wide: "mx-auto w-full max-w-6xl", readable: "mx-auto w-full max-w-2xl" };

const fade = "transition-opacity duration-150 ease-out motion-reduce:transition-none";

const barControl =
	"flex size-11 shrink-0 items-center justify-center rounded-pill text-text hover:bg-hover";

export function ScreenBarButton({ label, className, ...props }: ScreenBarButtonProps) {
	return (
		<button type="button" aria-label={label} className={clsx(barControl, className)} {...props} />
	);
}

export function ScreenFrame({
	meta,
	hero,
	title,
	width,
	compact,
	leading,
	actions,
	children,
	hideTitle,
	searchRow,
	titleIcon,
	barActions,
	safeAreaTop,
	scrollRootRef,
}: ScreenFrameProps) {
	const [sentinel, setSentinel] = useState<null | HTMLDivElement>(null);
	const [isScrolled, setIsScrolled] = useState(false);
	const collapsible = hero !== undefined || searchRow === undefined;
	const chromeTop = compact ? safeAreaTop + SCREEN_BAR_HEIGHT : 0;
	const hasTitleBlock = searchRow === undefined && hideTitle !== true;
	const column = width === undefined || width === "full" ? undefined : columnClasses[width];

	if (!compact && isScrolled) {
		setIsScrolled(false);
	}

	useEffect(() => {
		if (!compact) {
			return undefined;
		}
		if (sentinel === null || typeof IntersectionObserver !== "function") {
			return undefined;
		}
		const observer = new IntersectionObserver(
			(entries) => {
				const entry = entries.at(-1);
				if (entry !== undefined) {
					setIsScrolled(!entry.isIntersecting);
				}
			},
			{
				threshold: 0,
				root: scrollRootRef.current,
				rootMargin: `-${safeAreaTop + SCREEN_BAR_HEIGHT}px 0px 0px 0px`,
			},
		);
		observer.observe(sentinel);
		return () => observer.disconnect();
	}, [compact, safeAreaTop, scrollRootRef, sentinel]);

	const heroBlock =
		hero === undefined ? null : (
			<div className="relative">
				<div
					className="absolute inset-x-0"
					style={{ top: -chromeTop, height: chromeTop + hero.height }}
				>
					{hero.node}
				</div>
				{compact && (
					<div
						ref={setSentinel}
						aria-hidden="true"
						style={{ top: hero.height }}
						className="absolute h-px w-px"
					/>
				)}
			</div>
		);

	const heading = (
		<div className="flex min-w-0 items-center gap-2.5">
			{titleIcon === undefined ? null : (
				<AppIcon size="lg" name={titleIcon} className="shrink-0 text-text-muted" />
			)}
			<h1 className="line-clamp-2 min-w-0 flex-1 break-words font-display text-title text-text">
				{title}
			</h1>
		</div>
	);

	const titleBlock = (
		<div className={compact ? "grid gap-1" : "grid min-w-0 grow basis-72 gap-1"}>
			{heading}
			{meta}
		</div>
	);
	let header: ReactNode = null;
	if (compact) {
		header = hasTitleBlock ? <div className="px-4 pb-4">{titleBlock}</div> : null;
	} else if (hideTitle !== true || actions !== undefined) {
		header = (
			<header className="@container mb-5 flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
				{hideTitle === true ? null : titleBlock}
				{actions}
			</header>
		);
	}

	return (
		<>
			{compact && (
				<div
					data-scroll-obstruction="top"
					data-testid="screen-frame-bar"
					style={{ paddingTop: safeAreaTop }}
					className="group sticky top-0 z-20 shrink-0"
					data-solid={isScrolled || searchRow !== undefined ? "" : undefined}
				>
					<div
						aria-hidden="true"
						className={clsx(
							"absolute inset-0 border-b border-border bg-bg opacity-0 group-data-[solid]:opacity-100",
							fade,
						)}
					/>
					<div
						style={{ height: SCREEN_BAR_HEIGHT }}
						className="relative flex items-center gap-1.5 px-4"
					>
						{searchRow ?? (
							<>
								{leading}
								<span
									aria-hidden="true"
									className="min-w-0 flex-1 translate-y-1.5 truncate font-ui text-heading font-semibold text-text opacity-0 transition-[opacity,transform] duration-150 ease-out group-data-[solid]:translate-y-0 group-data-[solid]:opacity-100 motion-reduce:transition-none"
								>
									{title}
								</span>
								{barActions}
							</>
						)}
					</div>
				</div>
			)}
			{heroBlock}
			<div className={compact ? "relative" : "relative px-8 pt-8"}>
				<div className={column}>
					{header}
					{compact && searchRow !== undefined && <h1 className="sr-only">{title}</h1>}
					{compact && hero === undefined && collapsible && (
						<div className="h-px" ref={setSentinel} aria-hidden="true" />
					)}
					<div className={compact ? clsx("px-4", !hasTitleBlock && "pt-4") : undefined}>
						{children}
					</div>
				</div>
			</div>
		</>
	);
}
