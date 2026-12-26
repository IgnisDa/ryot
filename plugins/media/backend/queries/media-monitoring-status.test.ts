import { describe, expect } from "bun:test";

import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import { execution } from "../../tests/backend/automations/automation-test-utils";
import { monitoringRows, monitoringTarget } from "../../tests/backend/media-monitoring-rows";
import statusDefinition from "./media-monitoring-status.sandbox";

describe("media monitoring status query", () => {
	it.live(
		"pushes monitorability and status into one query and keeps duplicate results aligned",
		() =>
			Effect.gen(function* () {
				let queryCount = 0;
				const host = defineSandboxTestHost(statusDefinition.manifest, {
					executeRyotql: () =>
						Effect.sync(() => {
							queryCount++;
							return monitoringRows([monitoringTarget("entity-a", "library-1")]);
						}),
				});

				expect(
					yield* runSandboxTestScript(
						statusDefinition,
						{ entityIds: ["entity-a", "missing", "entity-a"] },
						host,
						execution,
					),
				).toEqual({
					items: [
						{ status: "found", entityId: "entity-a", isMediaMonitored: true },
						{ status: "notFound", entityId: "missing" },
						{ status: "found", entityId: "entity-a", isMediaMonitored: true },
					],
				});
				expect(queryCount).toBe(1);
			}),
		testTimeout,
	);
});
