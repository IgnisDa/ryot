import type {
	ApplicationActionReference,
	ApplicationShortcut,
	CaptureForm,
} from "@ryot-io/contract/modules/applications/schemas";
import { createRyotHostQuery } from "@ryot-io/plugin-client-sdk/react";
import { Effect, Schema } from "effect";

import { ApplicationsApi } from "#/api/applications";
import { KernelHostServices } from "#/host-services";
import { DEFAULT_PRESET_ID } from "#/modules/trackers/records-presets";

import { isUnavailable } from "./service";

export type CaptureFormRequest = {
	readonly optionId: string;
	readonly action: ApplicationActionReference;
};

class CaptureFormLoadError extends Schema.TaggedError<
	CaptureFormLoadError,
	{ readonly brand: unique symbol }
>()("CaptureFormLoadError", { cause: Schema.Unknown }) {}

export const captureFormRequest = (shortcut: ApplicationShortcut): CaptureFormRequest => ({
	action: shortcut.action,
	optionId: shortcut.optionId,
});

export const captureFormQuery = createRyotHostQuery<
	CaptureFormRequest,
	null | CaptureForm,
	KernelHostServices,
	CaptureFormLoadError
>(
	({ input, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.captureForm(hostServices.scope, {
				payload: {
					packageId: input.action.packageId,
					input: { optionId: input.optionId },
					operationSlug: input.action.operationSlug,
				},
			})
			.pipe(
				Effect.catchIf(isUnavailable, () => Effect.succeed(null)),
				Effect.mapError((cause) => new CaptureFormLoadError({ cause })),
			),
	{ cancelOnUnmount: true, hostServices: KernelHostServices },
);

export const shortcutPreset = (form: null | undefined | CaptureForm, presetId?: string) =>
	presetId === undefined || presetId === DEFAULT_PRESET_ID
		? undefined
		: form?.presets.find(({ id }) => id === presetId);
