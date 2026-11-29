import { MediaSandboxError } from "../lib/failures";

export const integrationRequestFailure = (label: string, status?: number) =>
	new MediaSandboxError({
		message:
			status === undefined
				? `${label} request failed`
				: `${label} request returned status ${status}`,
	});
