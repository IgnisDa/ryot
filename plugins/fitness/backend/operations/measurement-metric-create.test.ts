import { describe, expect } from "bun:test";

import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { inMemoryRyotql, type StoredTables } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import createDefinition from "./measurement-metric-create.sandbox";
import { measurementTables } from "./measurement-ryotql.test-support";

const { manifest } = createDefinition;

const execution = { metadata: {}, sandboxScriptId: "script-test" };

const recordingHost = (tables: StoredTables = measurementTables) =>
	defineSandboxTestHost(manifest, {
		executeRyotql: inMemoryRyotql({ tables, pluginId: "fitness-owner" }),
	});

const create = (input: { readonly name: string; readonly unit?: string }, tables?: StoredTables) =>
	runSandboxTestScript(createDefinition, input, recordingHost(tables), execution);

const rootEntity = (name: string, properties: Readonly<Record<string, string>>) => ({
	name,
	properties,
	target: { kind: "create" },
	entitySchemaSlug: "measurement-metric",
});

const pin = (source: Readonly<Record<string, string>>) => ({
	source,
	properties: {},
	propertiesMode: "merge",
	target: { kind: "existing", entityId: "library" },
	relationshipSchemaSlug: "measurement-metric-pinned",
});

describe("measurement metric create operation", () => {
	it.live(
		"trims custom metric names and units",
		() =>
			Effect.gen(function* () {
				expect(yield* create({ unit: " mmHg ", name: " Blood Pressure " })).toMatchObject({
					changes: {
						entity: rootEntity("Blood Pressure", { unit: "mmHg", key: "blood_pressure" }),
					},
				});
			}),
		testTimeout,
	);

	it.live(
		"normalizes whitespace and punctuation before applying a known metric unit",
		() =>
			Effect.gen(function* () {
				expect(yield* create({ name: " Hip " })).toMatchObject({
					changes: { entity: rootEntity("Hip", { unit: "cm", key: "hip" }) },
				});
				expect(yield* create({ name: "Hip!" })).toMatchObject({
					changes: { entity: rootEntity("Hip!", { unit: "cm", key: "hip" }) },
				});
			}),
		testTimeout,
	);

	it.live(
		"pins the first two metrics, along with one the user started with",
		() =>
			Effect.gen(function* () {
				const oneMetric = {
					...measurementTables,
					entity: (measurementTables.entity ?? []).filter(({ id }) => id !== "waist"),
				};

				const pinnedWeight = {
					...oneMetric,
					relationship: [
						{
							id: "pin-weight",
							sourceEntityId: "weight",
							targetEntityId: "library",
							relationshipSchemaPluginId: "fitness-owner",
							relationshipSchemaSlug: "measurement-metric-pinned",
						},
					],
				};

				expect((yield* create({ name: "Hip" }, oneMetric)).changes?.relationships).toEqual<unknown>(
					{ upserts: [pin({ kind: "existing", entityId: "weight" }), pin({ kind: "root" })] },
				);
				expect(
					(yield* create({ name: "Hip" }, pinnedWeight)).changes?.relationships,
				).toEqual<unknown>({ upserts: [pin({ kind: "root" })] });
				expect((yield* create({ name: "Hip" })).changes?.relationships).toBeUndefined();
			}),
		testTimeout,
	);
});
