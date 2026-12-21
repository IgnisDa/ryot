import { expect } from "bun:test";

import { DbError } from "@ryot-io/contract/errors";
import { definitionOwner, identityTupleKey } from "@ryot-io/contract/modules/plugins/references";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Cause, Effect, Exit, Layer, Option } from "effect";

import { databaseLayer } from "#testing/effect";

import { PluginRepository } from "../packages/repository";
import { PluginHttpRateLimitAuthority } from "./http-rate-limit-authority";

const declarations = (name: string, key: string, origin: string) => ({
	owner: definitionOwner(name),
	packageId: PluginPackageId.make(`test/${name}`),
	httpRateLimits: [{ key, requests: 5, origins: [origin], intervalMs: 1_000 }],
});

const authorityLayer = (
	listActiveHttpRateLimits: PluginRepository["Service"]["listActiveHttpRateLimits"],
) =>
	PluginHttpRateLimitAuthority.layer.pipe(
		Layer.provide(
			Layer.mergeAll(databaseLayer, Layer.mock(PluginRepository)({ listActiveHttpRateLimits })),
		),
	);

layer(
	authorityLayer(() =>
		Effect.succeed([declarations("database", "catalog.api", "https://api.example.com")]),
	),
)((test) => {
	test.effect(
		"resolves matched and unmatched request origins from active database manifests",
		() =>
			Effect.gen(function* () {
				const authority = yield* PluginHttpRateLimitAuthority;

				expect(yield* authority.resolve("https://API.EXAMPLE.COM:443/path?q=1")).toMatchObject({
					matched: true,
					origin: "https://api.example.com",
					declaration: {
						requests: 5,
						intervalMs: 1_000,
						origins: ["https://api.example.com"],
						key: identityTupleKey("http-origin", "https://api.example.com"),
					},
				});
				expect(yield* authority.resolve("https://other.example.com/path")).toEqual({
					matched: false,
					reason: "undeclared-origin",
					origin: "https://other.example.com",
				});
			}),
		testTimeout,
	);
});

layer(
	authorityLayer(() =>
		Effect.succeed([declarations("database", "catalog.api", "https://api.example.com")]),
	),
)((test) => {
	test.effect(
		"sandbox_http_redirects_admit_every_matched_hop: matches trailing-dot hosts",
		() =>
			Effect.gen(function* () {
				const authority = yield* PluginHttpRateLimitAuthority;

				expect(yield* authority.resolve("https://api.example.com./path")).toMatchObject({
					matched: true,
					origin: "https://api.example.com",
				});
			}),
		testTimeout,
	);
});

layer(authorityLayer(() => Effect.fail(new DbError({ message: "database unavailable" }))))(
	(test) => {
		test.effect(
			"propagates database failures instead of returning unmatched",
			() =>
				Effect.gen(function* () {
					const authority = yield* PluginHttpRateLimitAuthority;
					const exit = yield* Effect.exit(authority.resolve("https://api.example.com"));

					expect(Exit.isFailure(exit)).toBe(true);
					if (Exit.isFailure(exit)) {
						expect(Option.getOrThrow(Cause.findErrorOption(exit.cause))).toBeInstanceOf(DbError);
					}
				}),
			testTimeout,
		);
	},
);
