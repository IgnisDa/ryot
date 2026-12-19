import { describe, expect } from "bun:test";

import { pluginConfigEnvironmentKey } from "@ryot-io/contract/modules/plugins/plugin-config";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import type { Config, Types } from "effect";
import { ConfigProvider, Effect, Option, Redacted } from "effect";

import {
	booleanField,
	configFromPropertySchema,
	defineConfig,
	definePluginConfig,
	enumField,
	group,
	integerField,
	stringField,
} from "./index";

const packageId = PluginPackageId.make("ryot/subject");

const load = <A>(config: Config.Config<A>, values: Record<string, string>) =>
	config.pipe(
		Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(values)),
	);

describe("config definitions", () => {
	it.effect(
		"infers and loads defaults, options, redacted secrets, enums, and nested groups",
		() =>
			Effect.gen(function* () {
				const definition = defineConfig({
					port: integerField({
						label: "Port",
						envKey: "PORT",
						defaultValue: 8000,
						description: "Server port",
					}),
					server: group(
						{ label: "Server", description: "Server settings" },
						{
							enabled: booleanField({
								label: "Enabled",
								envKey: "ENABLED",
								description: "Enable server",
							}),
							token: stringField({
								secret: true,
								label: "Token",
								envKey: "TOKEN",
								description: "Server token",
								validation: { required: true },
							}),
							mode: enumField({
								label: "Mode",
								envKey: "MODE",
								description: "Server mode",
								choices: { kind: "static", values: [{ value: "safe" }, { value: "fast" }] },
							}),
						},
					),
				});

				const value = yield* load(definition.config, { MODE: "safe", TOKEN: "secret" });
				true satisfies Types.Equals<typeof value.port, number>;
				true satisfies Types.Equals<typeof value.server.token, Redacted.Redacted>;
				true satisfies Types.Equals<typeof value.server.mode, Option.Option<"safe" | "fast">>;
				expect(value.port).toBe(8000);
				expect(Redacted.value(value.server.token)).toBe("secret");
				expect(value.server.mode).toEqual(Option.some("safe"));
				expect(value.server.enabled).toEqual(Option.none());
				expect(definition.schema.fields.server).toMatchObject({
					type: "object",
					properties: { token: { secret: true, type: "string" } },
				});
			}),
		testTimeout,
	);

	it.effect(
		"derives plugin environment names without field overrides",
		() =>
			Effect.gen(function* () {
				const definition = definePluginConfig(packageId, {
					apiToken: stringField({
						description: "Plugin token",
						validation: { required: true },
						label: { key: "test.api-token" },
					}),
					region: enumField({
						defaultValue: "eu",
						description: "Plugin region",
						label: { key: "test.region" },
						choices: {
							kind: "static",
							values: [{ value: "eu", label: { key: "test.region-eu" } }, { value: "us" }],
						},
					}),
				});
				expect(pluginConfigEnvironmentKey(packageId, "apiToken")).toBe(
					"RYOT_PLUGIN__RYOT__SUBJECT__API_TOKEN",
				);
				expect(
					yield* load(definition.config, { RYOT_PLUGIN__RYOT__SUBJECT__API_TOKEN: "token" }),
				).toEqual({ region: "eu", apiToken: "token" });
				expect(
					group(
						{ description: "Plugin limits", label: { key: "test.limits" } },
						{ retries: integerField({ description: "Retries", label: { key: "test.retries" } }) },
					).schema,
				).toMatchObject({
					label: { key: "test.limits" },
					properties: { retries: { label: { key: "test.retries" } } },
				});
				expect(
					stringField({
						description: "Home server",
						label: { key: "test.server" },
						format: { kind: "server-url" },
					}).schema,
				).toEqual({
					type: "string",
					description: "Home server",
					label: { key: "test.server" },
					format: { kind: "server-url" },
				});
				expect(definition.schema.fields.region).toMatchObject({
					label: { key: "test.region" },
					choices: { values: [{ label: { key: "test.region-eu" } }, { value: "us" }] },
				});
			}),
		testTimeout,
	);

	it.effect(
		"loads a runtime PropertySchema with a caller-owned environment resolver",
		() =>
			Effect.gen(function* () {
				const schema = {
					unknownKeys: "strict",
					fields: {
						retries: {
							type: "integer",
							defaultValue: 2,
							label: "Retries",
							description: "Retry count",
						},
						provider: {
							type: "enum",
							label: "Provider",
							description: "Provider name",
							validation: { required: true },
							choices: { kind: "static", values: [{ value: "local" }, { value: "remote" }] },
						},
					},
				} satisfies PropertySchema;
				const config = configFromPropertySchema(
					schema,
					(path) => `PLUGIN_${path.join("_").toUpperCase()}`,
				);
				expect(yield* load(config, { PLUGIN_PROVIDER: "remote" })).toEqual({
					retries: 2,
					provider: "remote",
				});
			}),
		testTimeout,
	);

	it.effect(
		"loads equal local config keys independently for different packages",
		() =>
			Effect.gen(function* () {
				const otherPackageId = PluginPackageId.make("ryot/fixture");
				const fields = {
					apiToken: stringField({
						label: { key: "test.token" },
						description: "Provider token",
						validation: { required: true },
					}),
				};
				const values = {
					RYOT_PLUGIN__RYOT__SUBJECT__API_TOKEN: "first",
					RYOT_PLUGIN__RYOT__FIXTURE__API_TOKEN: "second",
				};
				expect(yield* load(definePluginConfig(packageId, fields).config, values)).toEqual({
					apiToken: "first",
				});
				expect(yield* load(definePluginConfig(otherPackageId, fields).config, values)).toEqual({
					apiToken: "second",
				});
			}),
		testTimeout,
	);

	it.effect(
		"reports the environment key and allowed values for invalid enums",
		() =>
			Effect.gen(function* () {
				const definition = defineConfig({
					mode: enumField({
						label: "Mode",
						envKey: "MODE",
						description: "Server mode",
						validation: { required: true },
						choices: { kind: "static", values: [{ value: "safe" }, { value: "fast" }] },
					}),
				});

				const error = yield* Effect.flip(load(definition.config, { MODE: "unsafe" }));
				expect(error.message).toContain("MODE must be one of: safe, fast");
			}),
		testTimeout,
	);
});
