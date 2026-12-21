import { expect } from "bun:test";

import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { fixtureManifest } from "@ryot-io/contract/testing";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Cause, Effect, Exit, Option } from "effect";

import {
	PluginPackageReservedError,
	PluginSurfaceError,
	PluginValidationError,
	validatePluginManifestPolicy,
	validatePluginManifestReferences,
} from "./validation";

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
