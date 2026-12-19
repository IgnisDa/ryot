import { expect } from "bun:test";

import { SandboxRunError } from "@ryot-io/contract/errors";
import { UserId } from "@ryot-io/contract/schema/brands";
import { SandboxExecutionAuthority } from "@ryot-io/sandbox/host/authority";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";

import { SandboxRepository } from "../registry/repository";
import { SandboxExecutionAuthorityLive } from "./authority";
import { makeUserPluginRevision, makeUserPrincipal } from "./principal.test-support";

const owner = UserId.make("owner");

layer(
	SandboxExecutionAuthorityLive.pipe(
		Layer.provide(
			Layer.mergeAll(Layer.mock(DatabaseSession)({}), Layer.mock(SandboxRepository)({})),
		),
	),
)("plugin build authority", (test) => {
	test.effect("trusts a build as its owner without a pin", () =>
		Effect.gen(function* () {
			const authority = yield* SandboxExecutionAuthority;
			expect(
				yield* authority.resolve(
					makeUserPrincipal({ subject: { userId: owner, type: "plugin-build" } }),
				),
			).toBe("user");
			assertExitFails(
				yield* Effect.exit(
					authority.resolve(
						makeUserPrincipal({
							subject: { userId: owner, type: "plugin-build" },
							pluginRevision: makeUserPluginRevision({
								slug: "built",
								ownerId: owner,
								compiledHashes: {},
							}),
						}),
					),
				),
				new SandboxRunError({
					kind: "missing-artifact",
					message: "Sandbox execution pin does not match its stored authority",
				}),
			);
		}),
	);
});
