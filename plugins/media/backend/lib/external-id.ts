import { Effect } from "@ryot-io/plugin-kit/effect";

import { MediaSandboxError } from "./failures";

/** The positive integer an id names; `label` names the kind of id in the failure. */
export const numericExternalId = (value: null | string, label: string, field = "externalId") => {
	const id = value !== null && /^\d+$/.test(value) ? Number(value) : Number.NaN;
	return Number.isSafeInteger(id) && id > 0
		? Effect.succeed(id)
		: Effect.fail(new MediaSandboxError({ message: `${field} must be a numeric ${label} ID` }));
};
