import type { PublishedSection } from "@ryot-io/contract/modules/publishing/schemas";
import { Sparkline } from "@ryot-io/plugin-ui-sdk/charts";

import { chartPoints, ownText } from "./values";

/** The shape of a chart, small enough to tell it from the others. */
export default function Glance({
	name,
	section,
}: {
	readonly name: string;
	readonly section: PublishedSection;
}) {
	const measured = section.columns.at(1);
	return measured ? (
		<Sparkline tone="accent" ariaLabel={ownText(name)} points={chartPoints(section, measured)} />
	) : null;
}
