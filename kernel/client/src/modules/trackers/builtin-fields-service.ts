import type {
	TrackerField,
	TrackerFieldSets,
	TrackerFieldsQuery,
	UpdateTrackerFields,
} from "@ryot-io/contract/modules/applications/trackers";
import { createRyotHostMutation, createRyotHostQuery } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "effect";

import { ApplicationsApi } from "#/api/applications";
import type { AuthenticatedApiError } from "#/api/authenticated";
import { KernelHostServices } from "#/host-services";

import { designFields } from "./draft";

type FieldSets = typeof TrackerFieldSets.Type;

export const trackerFieldsQuery = createRyotHostQuery<
	typeof TrackerFieldsQuery.Type,
	FieldSets,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.trackerFields(hostServices.scope, { query: input }),
	{ hostServices: KernelHostServices },
);

export const updateTrackerFieldsMutation = createRyotHostMutation<
	typeof UpdateTrackerFields.Type,
	FieldSets,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, client, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.updateTrackerFields(hostServices.scope, { payload: input })
			.pipe(Effect.tap(() => client.mutationCompleted.refresh)),
	{ hostServices: KernelHostServices },
);

export const sameFields = (left: readonly TrackerField[], right: readonly TrackerField[]) =>
	JSON.stringify(designFields(left)) === JSON.stringify(designFields(right));

const mergeOptions = (
	mine: TrackerField["options"],
	latest: TrackerField["options"],
): TrackerField["options"] => [
	...mine,
	...latest.filter((option) => !mine.some(({ id }) => id === option.id)),
];

export const keepFieldChanges = (
	mine: readonly TrackerField[],
	latest: readonly TrackerField[],
): TrackerField[] => [
	...mine.map((field) => {
		const current = latest.find(({ id }) => id === field.id);
		return current === undefined
			? field
			: { ...field, options: mergeOptions(field.options, current.options) };
	}),
	...latest.filter((field) => !mine.some(({ id }) => id === field.id)),
];
