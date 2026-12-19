import clsx from "clsx";
import { type ComponentProps, createContext, type ReactNode, useContext } from "react";

const cardPadding = { none: "", md: "p-4", lg: "p-5" } as const;

type RowContent = {
	readonly title: ReactNode;
	readonly className?: string;
	readonly leading?: ReactNode;
	readonly trailing?: ReactNode;
	readonly description?: ReactNode;
};

export function Row(props: RowContent) {
	return <RowLayout element="div" {...props} />;
}

const InsideRowGroup = createContext(false);

/** True inside a `RowGroup`, whose rows pad themselves away from its border. */
export const useInsideRowGroup = () => useContext(InsideRowGroup);

export function RowGroup({ children, className, ...props }: ComponentProps<"div">) {
	return (
		<div
			className={clsx(
				"divide-y divide-border overflow-hidden rounded-lg border border-border-card bg-surface",
				className,
			)}
			{...props}
		>
			<InsideRowGroup value>{children}</InsideRowGroup>
		</div>
	);
}

const InsideCard = createContext(false);

/** True inside a `Card`, where framed content such as a table drops its own surface. */
export const useInsideCard = () => useContext(InsideCard);

export function Card({
	children,
	className,
	padding = "md",
	...props
}: ComponentProps<"div"> & { readonly padding?: keyof typeof cardPadding }) {
	return (
		<div
			className={clsx(
				"rounded-lg border border-border-card bg-surface",
				cardPadding[padding],
				className,
			)}
			{...props}
		>
			<InsideCard value>{children}</InsideCard>
		</div>
	);
}

export function RowLayout(
	props: RowContent & {
		readonly element: "div" | "label";
		readonly titleId?: string | undefined;
		readonly descriptionId?: string | undefined;
	},
) {
	const Element = props.element;
	const grouped = useInsideRowGroup();
	return (
		<Element
			className={clsx("flex min-h-14 items-center gap-4 py-3", grouped && "px-4", props.className)}
		>
			{props.leading}
			<span className="block min-w-0 flex-1">
				<span id={props.titleId} className="block text-body font-medium text-text">
					{props.title}
				</span>
				{props.description !== undefined && (
					<span id={props.descriptionId} className="block text-label text-text-muted">
						{props.description}
					</span>
				)}
			</span>
			{props.trailing}
		</Element>
	);
}
