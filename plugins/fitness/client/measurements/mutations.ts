import {
	createRyotBackgroundSubmission,
	createRyotMutation,
} from "@ryot-io/plugin-client-sdk/react";
import type { LocalMessage } from "@ryot-io/plugin-kit/messages";

import type {
	MeasurementMetricDeleteInput,
	MeasurementMetricDeleteOutput,
	MeasurementMetricPinInput,
	MeasurementMetricPinOutput,
} from "../../shared/measurement-metric-operations";
import type {
	MeasurementEntry,
	MeasurementReadingDeleteInput,
	MeasurementReadingUpdateInput,
} from "../../shared/measurement-reading-operations";
import { catalogMessage } from "../../shared/messages.generated";
import {
	measurementMetricDeleteContract,
	measurementMetricPinContract,
	measurementReadingDeleteContract,
	measurementReadingLogContract,
	measurementReadingUpdateContract,
} from "../../shared/operation-contracts";
import type { FitnessText } from "../messages";

export const logReadingsSubmission = createRyotBackgroundSubmission({
	contract: measurementReadingLogContract,
	input: ({ input, submittedAt, submissionId }) => ({ ...input.entry, submittedAt, submissionId }),
	label: (input: { readonly label: LocalMessage; readonly entry: MeasurementEntry }) => input.label,
});

export const updateReadingsSubmission = createRyotBackgroundSubmission({
	input: ({ input }) => input.update,
	contract: measurementReadingUpdateContract,
	label: (_input: { readonly update: typeof MeasurementReadingUpdateInput.Type }) =>
		catalogMessage("client.measurements.updated"),
});

export const deleteReadingsSubmission = createRyotBackgroundSubmission({
	input: ({ input }) => input.remove,
	contract: measurementReadingDeleteContract,
	label: (_input: { readonly remove: typeof MeasurementReadingDeleteInput.Type }) =>
		catalogMessage("client.measurements.deleted"),
});

export const deleteMetricMutation = createRyotMutation<
	typeof MeasurementMetricDeleteInput.Type,
	typeof MeasurementMetricDeleteOutput.Type
>(({ input, client }) =>
	client.operations.invoke({ input, contract: measurementMetricDeleteContract }),
);

export const pinMetricMutation = createRyotMutation<
	MeasurementMetricPinInput,
	typeof MeasurementMetricPinOutput.Type
>(({ input, client }) =>
	client.operations.invoke({ input, contract: measurementMetricPinContract }),
);

export const readingFailureMessage = (
	text: FitnessText,
	error: null | Error,
	action: "log" | "edit" | "delete",
) =>
	error === null
		? undefined
		: text("client.measurements.failure", { action: action === "delete" ? "delete" : "save" });
