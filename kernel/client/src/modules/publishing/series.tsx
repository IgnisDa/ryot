import type { PublishedSection } from "@ryot-io/contract/modules/publishing/schemas";
import { UTC } from "@ryot-io/contract/schema/time-zone";
import type { Text } from "@ryot-io/i18n/text";
import { countUnit, durationUnit, measureUnit } from "@ryot-io/plugin-ui-sdk";
import { PeriodTrendChart } from "@ryot-io/plugin-ui-sdk/charts";

import { chartPoints, usePublishedText } from "./values";

const amount = countUnit(() => "");
const level = measureUnit("");

export default function Series({
	name,
	compact,
	section,
}: {
	readonly name: Text;
	readonly compact: boolean;
	readonly section: PublishedSection;
}) {
	const text = usePublishedText();
	const { chart, columns } = section;
	const measured = columns.at(1);
	if (!chart || !measured) {
		return null;
	}
	const plain = chart.mark === "bar" ? amount : level;
	return (
		<PeriodTrendChart
			timeZone={UTC}
			ariaLabel={name}
			mark={chart.mark}
			compact={compact}
			grouping={chart.grouping}
			label={text(measured.label)}
			current={chartPoints(section, measured)}
			unit={measured.unit ? durationUnit(measured.unit) : plain}
		/>
	);
}
