import type { Text } from "@ryot-io/i18n/text";
import type { ReactNode } from "react";

import { Card } from "./surface";

/** One chart, table or figure group under a heading, with optional controls such as a `SegmentedControl`. */
export function ChartCard(props: {
	readonly title: Text;
	readonly children: ReactNode;
	readonly controls?: ReactNode;
	readonly headingLevel?: 2 | 3;
	readonly description?: ReactNode;
}) {
	const Heading = props.headingLevel === 2 ? "h2" : "h3";
	return (
		<Card className="flex min-w-0 flex-col gap-4">
			<header className="flex min-w-0 flex-wrap items-start justify-between gap-3">
				<div className="min-w-0">
					<Heading className="text-body font-semibold text-text">{props.title}</Heading>
					{props.description === undefined ? null : (
						<p className="text-label text-text-muted">{props.description}</p>
					)}
				</div>
				{props.controls === undefined ? null : (
					<div className="flex min-w-0 flex-wrap items-center gap-2">{props.controls}</div>
				)}
			</header>
			{props.children}
		</Card>
	);
}
