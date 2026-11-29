import { Effect } from "@ryot-app/plugin-backend-sdk/effect";

import { mediaFailureMessage } from "./error-message";

export const resolutionActivityRun =
	<Input, Host>(resolve: {
		readonly run: (
			input: Input,
			host: Host,
		) => Effect.Effect<{ readonly externalId: null | string }, unknown>;
	}) =>
	(input: Input, host: Host) =>
		resolve.run(input, host).pipe(
			Effect.map(({ externalId }) => ({ externalId, status: "completed" as const })),
			Effect.catch((error) =>
				Effect.succeed({ status: "failed" as const, message: mediaFailureMessage(error) }),
			),
			Effect.map((output) => ({ output })),
		);
