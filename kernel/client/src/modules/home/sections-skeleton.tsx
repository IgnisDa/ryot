import { Skeleton } from "@ryot-io/plugin-ui-sdk";

const SECTION_COUNT = 3;

/** Stands in for Home's sections at about the size they take, so nothing below moves far. */
export function HomeSectionsSkeleton() {
	return (
		<div className="grid min-w-0 gap-8">
			{Array.from({ length: SECTION_COUNT }, (_, index) => (
				<div key={index} className="grid gap-3">
					<Skeleton className="h-6 w-36 rounded-md" />
					<Skeleton className="h-44 rounded-xl" />
				</div>
			))}
		</div>
	);
}
