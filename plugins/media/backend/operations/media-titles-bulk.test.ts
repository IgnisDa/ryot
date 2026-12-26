import { describe, expect } from "bun:test";

import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import type { MediaTitlesBulkInput } from "../../shared/media-titles-bulk-operations";
import { execution } from "../../tests/backend/automations/automation-test-utils";
import definition from "./media-titles-bulk.sandbox";

const run = (input: typeof MediaTitlesBulkInput.Type) =>
	runSandboxTestScript(
		definition,
		input,
		defineSandboxTestHost(definition.manifest, {}),
		execution,
	);

describe("bulk title changes", () => {
	it.live(
		"clears everything recorded on each removed title",
		() =>
			Effect.gen(function* () {
				const { output, changes } = yield* run({
					action: "remove",
					entityIds: ["one", "two"],
					entitySchemaSlug: "movie",
				});
				expect(output).toEqual({ count: 2 });
				expect(changes?.entities?.clears?.map(({ entityId }) => String(entityId))).toEqual([
					"one",
					"two",
				]);
			}),
		testTimeout,
	);

	it.live(
		"finishes titles at once but never a whole show",
		() =>
			Effect.gen(function* () {
				const { changes } = yield* run({
					action: "complete",
					entityIds: ["one", "two"],
					entitySchemaSlug: "movie",
				});
				expect(changes?.events?.changes).toMatchObject([
					{ eventSchemaSlug: "complete", entity: { entityId: "one" } },
					{ eventSchemaSlug: "complete", entity: { entityId: "two" } },
				]);
				const refused = yield* Effect.flip(
					run({ entityIds: ["one"], action: "complete", entitySchemaSlug: "show" }),
				);
				expect(refused).toMatchObject({
					reason: { key: "rejection.activity.cannot-complete-directly" },
				});
			}),
		testTimeout,
	);
});
