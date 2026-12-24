import type { Text } from "@ryot-io/i18n/text";
import clsx from "clsx";

import { Skeleton } from "./feedback";
import { resultCardClass, resultsLayoutClasses } from "./results-layout";
import { entityArtworkClassName } from "./sync";

type SkeletonLayout = "grid" | "list" | "table";

const placeholders = { list: 8, grid: 14, table: 12 } as const satisfies Record<
	SkeletonLayout,
	number
>;

/** The shape of one result while it loads: its artwork, name and one line of detail. */
export function ResultSkeleton(props: { readonly layout: "grid" | "list" }) {
	const grid = props.layout === "grid";
	return (
		<div
			aria-hidden="true"
			className={grid ? `${resultCardClass} gap-2` : "flex min-w-0 items-center gap-3.5"}
		>
			<Skeleton className={clsx("shrink-0", entityArtworkClassName(props.layout))} />
			<div className="grid min-w-0 flex-1 content-start gap-2">
				<Skeleton className="h-4 w-3/4 max-w-60" />
				<Skeleton className="h-3 w-1/2 max-w-40" />
			</div>
		</div>
	);
}

/** Holds the place of a list of results, in the layout they will have. */
export function ResultsSkeleton(props: { readonly label: Text; readonly layout: SkeletonLayout }) {
	const { label, layout } = props;
	return (
		<div role="status" className="@container">
			<span className="sr-only">{label}</span>
			<div className={layout === "table" ? "grid gap-2" : resultsLayoutClasses[layout]}>
				{Array.from({ length: placeholders[layout] }, (_, index) =>
					layout === "table" ? (
						<Skeleton key={index} className="h-10" />
					) : (
						<ResultSkeleton key={index} layout={layout} />
					),
				)}
			</div>
		</div>
	);
}
