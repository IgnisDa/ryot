import { describe, expect } from "bun:test";

import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import logDefinition from "./measurement-reading-log.sandbox";
import { executeMeasurementRyotql } from "./measurement-ryotql.test-support";

const { manifest } = logDefinition;

const execution = { metadata: {}, sandboxScriptId: "script-test" };
const occurredAt = "2026-04-27T08:00:00.000Z";

const host = defineSandboxTestHost(manifest, { executeRyotql: executeMeasurementRyotql });

const log = (
	input:
		| { readonly value: number; readonly optionId: string }
		| {
				readonly comment?: string;
				readonly values: readonly { readonly value: number; readonly metricId: string }[];
		  },
) =>
	runSandboxTestScript(
		logDefinition,
		{ ...input, occurredAt, submittedAt: occurredAt, submissionId: "submission-test" },
		host,
		execution,
	);

describe("measurement reading log operation", () => {
	it.live(
		"rejects metrics that are not the caller's measurement metrics and invalid entries",
		() =>
			Effect.gen(function* () {
				for (const metricId of ["missing", "exercise-1"]) {
					const failure = yield* Effect.flip(
						log({
							values: [
								{ value: 70, metricId: "weight" },
								{ metricId, value: 1 },
							],
						}),
					);
					expect(failure).toMatchObject({
						_tag: "OperationRejectedError",
						reason: { key: "rejection.measurement-metric.missing" },
					});
				}
				for (const values of [
					[],
					[{ value: Number.NaN, metricId: "weight" }],
					[
						{ value: 70, metricId: "weight" },
						{ value: 71, metricId: "weight" },
					],
				]) {
					yield* Effect.flip(log({ values }));
				}
				yield* Effect.flip(
					runSandboxTestScript(
						logDefinition,
						{
							occurredAt: "yesterday",
							submittedAt: occurredAt,
							submissionId: "submission-test",
							values: [{ value: 70, metricId: "weight" }],
						},
						host,
						execution,
					),
				);
			}),
		testTimeout,
	);
});
