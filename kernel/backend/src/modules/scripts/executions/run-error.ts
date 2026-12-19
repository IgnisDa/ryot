import { SandboxRunError, unknownToMessage } from "@ryot-io/contract/errors";

export const infrastructureRunError = (error: unknown) =>
	new SandboxRunError({ kind: "infrastructure", message: unknownToMessage(error) });
