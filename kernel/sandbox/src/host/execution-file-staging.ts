import type { SandboxRunError } from "@ryot-io/contract/errors";
import type { Effect } from "effect";
import { Context } from "effect";

import type { SandboxRunInput } from "./invocation";

export class ExecutionFileStaging extends Context.Service<
	ExecutionFileStaging,
	{
		prepare: (
			input: SandboxRunInput,
		) => Effect.Effect<
			null | ((outputs: ReadonlyArray<Uint8Array>) => Effect.Effect<string[], SandboxRunError>),
			SandboxRunError
		>;
	}
>()("@ryot-io/sandbox/host/execution-file-staging/ExecutionFileStaging") {}
