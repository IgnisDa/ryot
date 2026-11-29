import { Schema } from "@ryot-app/plugin-kit/effect";
import { IsoTimestamp, NonBlankString, SubmissionEnvelope } from "@ryot-app/plugin-kit/schema";

export const measurementReadingLogOperationSlug = "measurement-reading-log";
export const measurementReadingUpdateOperationSlug = "measurement-reading-update";
export const measurementReadingDeleteOperationSlug = "measurement-reading-delete";

export const MEASUREMENT_EVENT_BATCH_SIZE = 100;

export const MeasurementEntry = Schema.Struct({
	occurredAt: IsoTimestamp,
	comment: Schema.optional(Schema.Trim),
	values: Schema.Array(Schema.Struct({ value: Schema.Finite, metricId: NonBlankString })).pipe(
		Schema.check(Schema.isMinLength(1)),
		Schema.check(
			Schema.makeFilter(
				(values) =>
					new Set(values.map(({ metricId }) => metricId)).size === values.length ||
					"Each metric can be recorded once",
			),
		),
	),
});

export type MeasurementEntry = typeof MeasurementEntry.Type;

export const MeasurementReadingLogInput = Schema.Struct({
	...MeasurementEntry.fields,
	values: MeasurementEntry.fields.values.pipe(
		Schema.check(Schema.isMaxLength(MEASUREMENT_EVENT_BATCH_SIZE)),
	),
	...SubmissionEnvelope.fields,
});

export type MeasurementReadingLogInput = typeof MeasurementReadingLogInput.Type;

export const MeasurementReadingUpdateInput = Schema.Struct({
	...MeasurementEntry.fields,
	entryId: NonBlankString,
});

export const MeasurementReadingDeleteInput = Schema.Struct({ entryId: NonBlankString });

export const MeasurementReadingOutput = Schema.Struct({ count: Schema.Int });

export const MeasurementReadingLogOutput = Schema.Struct({ count: Schema.Int });
