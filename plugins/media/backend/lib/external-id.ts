import { Effect } from "@ryot-io/plugin-kit/effect";

import { MediaSandboxError } from "./failures";

/** The positive integer an `externalId` names; `label` names the kind of id in the failure. */
export const numericExternalId = (externalId: string, label: string) => {
	const value = /^\d+$/.test(externalId) ? Number(externalId) : Number.NaN;
	return Number.isSafeInteger(value) && value > 0
		? Effect.succeed(value)
		: Effect.fail(new MediaSandboxError({ message: `externalId must be a numeric ${label} id` }));
};
