import { describe, expect } from "bun:test";

import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { inMemoryRyotql } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import updateDefinition from "./measurement-metric-update.sandbox";

const metric = (id: string, name: string, properties: Readonly<Record<string, string>>) => ({
	id,
	name,
	properties,
	entitySchemaPluginId: "fitness-owner",
	updatedAt: "2026-04-27T08:00:00.000Z",
	entitySchemaSlug: "measurement-metric",
});

const update = (input: {
	readonly name: string;
	readonly unit?: string;
	readonly metricId: string;
}) =>
	runSandboxTestScript(
		updateDefinition,
		input,
		defineSandboxTestHost(updateDefinition.manifest, {
			executeRyotql: inMemoryRyotql({
				pluginId: "fitness-owner",
				tables: {
					entity: [
						metric("waist", "Waist", { unit: "cm", key: "waist" }),
						metric("pulse", "Restng pulse", { unit: "bpm", key: "restng_pulse" }),
					],
				},
			}),
		}),
		{ metadata: {}, sandboxScriptId: "script-test" },
	);

describe("measurement metric update operation", () => {
	it.live(
		"renames a metric in place and moves its key along",
		() =>
			Effect.gen(function* () {
				const { changes } = yield* update({
					unit: "bpm",
					metricId: "pulse",
					name: "Resting pulse",
				});
				expect(changes?.entity).toMatchObject({
					name: "Resting pulse",
					properties: { unit: "bpm", key: "resting_pulse" },
					target: { entityId: "pulse", expected: { name: "Restng pulse" } },
				});
			}),
		testTimeout,
	);

	it.live(
		"refuses the name of another metric but keeps its own",
		() =>
			Effect.gen(function* () {
				const taken = yield* Effect.flip(update({ name: "waist!", metricId: "pulse" }));
				expect(taken).toMatchObject({ reason: { key: "rejection.measurement-metric.duplicate" } });
				const { changes } = yield* update({ name: "WAIST", metricId: "waist" });
				expect(changes?.entity).toMatchObject({ name: "WAIST" });
			}),
		testTimeout,
	);
});
