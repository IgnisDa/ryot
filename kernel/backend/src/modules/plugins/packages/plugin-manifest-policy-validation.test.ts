import { expect } from "bun:test";

import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { fixtureManifest } from "@ryot-io/contract/testing";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { it } from "@voila.dev/effect-bun-test";
import { Cause, Effect, Exit, Option } from "effect";

import {
	decodePluginManifest,
	PluginPackageReservedError,
	PluginSurfaceError,
	PluginValidationError,
	validatePluginManifestPolicy,
	validatePluginManifestReferences,
} from "./validation";

const requireFixtureScript = () => {
	const script = fixtureManifest().scripts[0];
	assert(script);
	return script;
};

it.effect(
	"applies system and user manifest policy",
	() =>
		Effect.gen(function* () {
			const {
				automationType: _automationType,
				inputProjection: _inputProjection,
				...common
			} = requireFixtureScript();
			const script = { ...common, slug: "fixture.script", kind: "operation" as const };
			const allowed = {
				...fixtureManifest(),
				scripts: [...fixtureManifest().scripts, script],
				crons: [
					{
						slug: "hourly",
						description: "Hourly",
						scriptSlug: script.slug,
						schedule: { cron: "0 * * * *" } as const,
					},
				],
			};
			yield* validatePluginManifestPolicy(
				{
					...allowed,
					userBootstrap: [{ slug: "seed", description: "Seed", scriptSlug: script.slug }],
				},
				{ scope: "user", systemPackageIds: new Set() },
			);
			yield* validatePluginManifestPolicy(
				{
					...allowed,
					userBootstrap: [{ slug: "seed", description: "Seed", scriptSlug: script.slug }],
					httpRateLimits: [
						{ requests: 1, key: "outbound", intervalMs: 1_000, origins: ["https://example.com"] },
					],
				},
				{ scope: "system" },
			);

			const rejected = yield* Effect.exit(
				validatePluginManifestPolicy(
					{
						...allowed,
						userBootstrap: [{ slug: "seed", description: "Seed", scriptSlug: script.slug }],
						httpRateLimits: [
							{ requests: 1, key: "outbound", intervalMs: 1_000, origins: ["https://example.com"] },
						],
					},
					{ scope: "user", systemPackageIds: new Set() },
				),
			);
			assert(Exit.isFailure(rejected));
			const failure = Option.getOrThrow(Cause.findErrorOption(rejected.cause));
			assert(failure instanceof PluginSurfaceError);
			expect([...failure.surfaces].sort(compareCodeUnits)).toEqual(["httpRateLimits"]);
		}),
	testTimeout,
);

it.effect(
	"reserves OAuth providers for system plugins",
	() =>
		Effect.gen(function* () {
			const manifest = {
				...fixtureManifest(),
				oauthProviders: [
					{
						slug: "account",
						scopes: ["read"],
						pkce: "S256" as const,
						name: { key: "test.account" },
						clientIdConfigKey: "clientId",
						clientSecretConfigKey: "clientSecret",
						tokenUrl: "https://accounts.example.test/token",
						tokenEndpointAuth: "client_secret_post" as const,
						authorizeUrl: "https://accounts.example.test/authorize",
					},
				],
			};
			yield* validatePluginManifestPolicy(manifest, { scope: "system" });
			const rejected = yield* Effect.exit(
				validatePluginManifestPolicy(manifest, { scope: "user", systemPackageIds: new Set() }),
			);
			assert(Exit.isFailure(rejected));
			const failure = Option.getOrThrow(Cause.findErrorOption(rejected.cause));
			assert(failure instanceof PluginSurfaceError);
			expect(failure.surfaces).toEqual(["oauthProviders"]);
		}),
	testTimeout,
);

it.effect(
	"reserves Ryot's publishers for bundled plugins",
	() =>
		Effect.gen(function* () {
			yield* validatePluginManifestPolicy(fixtureManifest(PluginPackageId.make("ryot/community")), {
				scope: "system",
			});
			yield* validatePluginManifestPolicy(
				fixtureManifest(PluginPackageId.make("ryot-labs/community")),
				{ scope: "user", systemPackageIds: new Set() },
			);

			for (const publisher of [
				"ryot",
				"official",
				"system",
				"kernel",
				"core",
				"admin",
				"ryot-io",
			]) {
				const packageId = PluginPackageId.make(`${publisher}/community`);
				const rejected = yield* Effect.exit(
					validatePluginManifestPolicy(fixtureManifest(packageId), {
						scope: "user",
						systemPackageIds: new Set(),
					}),
				);
				assert(Exit.isFailure(rejected));
				const failure = Option.getOrThrow(Cause.findErrorOption(rejected.cause));
				assert(failure instanceof PluginPackageReservedError);
				expect(failure.packageId).toBe<unknown>(packageId);
			}
		}),
	testTimeout,
);

it.effect(
	"rejects a manifest whose saved view uses the kernel calendar renderer",
	() =>
		Effect.gen(function* () {
			const manifest = fixtureManifest();
			const savedView = {
				sortOrder: 0,
				settings: {},
				slug: "calendar",
				icon: "calendar",
				dataSources: null,
				name: { key: "test.calendar" },
				renderer: { kind: "kernel", name: "calendar" },
			};
			const exit = yield* Effect.exit(
				decodePluginManifest({ ...manifest, savedViews: [savedView] }),
			);
			expect(Exit.isFailure(exit)).toBe(true);
			expect(Exit.isSuccess(yield* Effect.exit(decodePluginManifest(manifest)))).toBe(true);
		}),
	testTimeout,
);

it.effect(
	"refuses wildcard origins that cover every site of a public suffix",
	() =>
		Effect.gen(function* () {
			yield* validatePluginManifestReferences({
				...fixtureManifest(),
				httpOrigins: ["https://*.us.archive.org", "https://*.example.com"],
			});
			for (const origin of ["https://*.co.uk", "https://*.github.io"]) {
				const error = yield* Effect.flip(
					validatePluginManifestReferences({ ...fixtureManifest(), httpOrigins: [origin] }),
				);
				assert(error instanceof PluginValidationError);
				expect(error.issues).toEqual([
					`httpOrigins entry ${origin} covers every site of a public suffix`,
				]);
			}
		}),
	testTimeout,
);
