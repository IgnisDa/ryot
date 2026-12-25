import { Schema } from "@ryot-io/plugin-kit/effect";
import { NonBlankString } from "@ryot-io/plugin-kit/schema";

import { measurementMetricKey, measurementMetricUnit } from "./measurement-metrics";

export const MEASUREMENT_PIN_LIMIT = 3;

const metricFields = {
	unit: Schema.optional(Schema.Trim),
	name: Schema.Trim.pipe(
		Schema.check(
			Schema.makeFilter(
				(name) =>
					measurementMetricKey(name).length > 0 || "Name must produce a non-empty metric key",
			),
		),
	),
};

const hasCanonicalUnit = Schema.makeFilter(
	({ name, unit }: { readonly name: string; readonly unit?: string | undefined }) => {
		const canonical = measurementMetricUnit(measurementMetricKey(name));
		return canonical === undefined || !unit || unit === canonical || `Unit must be ${canonical}`;
	},
);

export const MeasurementMetricCreateInput = Schema.Struct(metricFields).pipe(
	Schema.check(hasCanonicalUnit),
);

export type MeasurementMetricCreateInput = typeof MeasurementMetricCreateInput.Type;

export const MeasurementMetricCreateOutput = Schema.Struct({});

export const MeasurementMetricUpdateInput = Schema.Struct({
	...metricFields,
	metricId: NonBlankString,
}).pipe(Schema.check(hasCanonicalUnit));

export const MeasurementMetricUpdateOutput = Schema.Struct({});

export const MeasurementMetricDeleteInput = Schema.Struct({ metricId: NonBlankString });

export const MeasurementMetricDeleteOutput = Schema.Struct({});

export const MeasurementMetricPinInput = Schema.Struct({
	pinned: Schema.Boolean,
	metricId: NonBlankString,
});

export type MeasurementMetricPinInput = typeof MeasurementMetricPinInput.Type;

export const MeasurementMetricPinOutput = Schema.Struct({ pinned: Schema.Boolean });
