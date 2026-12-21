import { describe, expect } from "bun:test";

import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import type { MediaUserDataAction } from "../../shared/media-user-data-operations";
import { execution } from "../../tests/backend/automations/automation-test-utils";
import definition from "./media-user-data.sandbox";

const { manifest } = definition;

const submittedAt = "2026-10-27T09:00:00.000Z";
const submissionId = "submission-1";

const run = (input: MediaUserDataAction) =>
	runSandboxTestScript(
		definition,
		{ ...input, submittedAt, submissionId },
		defineSandboxTestHost(manifest, {}),
		execution,
	);

describe("media user data operation", () => {
	it.live(
		"merges one media graph",
		() =>
			Effect.gen(function* () {
				expect(
					yield* run({
						action: "merge",
						mergeFrom: "source-1",
						mergeInto: "target-1",
						entitySchemaSlug: "show",
					}),
				).toEqual<unknown>({
					output: {},
					changes: {
						entities: {
							merges: [{ mergeFrom: "source-1", mergeInto: "target-1", entitySchemaSlug: "show" }],
						},
					},
				});
			}),
		testTimeout,
	);
});
