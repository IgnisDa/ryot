import { Effect, Layer, Schema } from "effect";

export const integrationTestVariable = "RYOT_TEST_INTEGRATION";

class IntegrationTestScopeError extends Schema.TaggedError<
	IntegrationTestScopeError,
	{ readonly brand: unique symbol }
>()("IntegrationTestScopeError", { message: Schema.String }) {}

// Tests replace the ConfigProvider, so the runner's process environment is read directly.
export const requireIntegrationTest = Effect.suspend(() =>
	Bun.env[integrationTestVariable] === "true"
		? Effect.void
		: Effect.fail(
				new IntegrationTestScopeError({
					message:
						"This test needs the provisioned database or sandbox sidecar. Name its file *.integration.test.ts so the package's test:integration script runs it.",
				}),
			),
);

export const integrationTestLayer = Layer.effectDiscard(requireIntegrationTest);
