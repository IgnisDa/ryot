import { expect } from "bun:test";

import { BunCrypto } from "@effect/platform-bun";
import { SandboxRunError } from "@ryot-io/contract/errors";
import { SandboxScriptId, UserId } from "@ryot-io/contract/schema/brands";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { makeUserPluginRevision } from "./executor.test-support";
import { makeSandboxHostConfigLayer, testExecutionId } from "./host.test-support";
import type { SandboxPrincipal } from "./principal";
import { SandboxSidecarQuarantine } from "./quarantine";
import { makeUserPrincipal, makeUserSubject } from "./run-input.test-support";
import { SandboxStateStore } from "./state-store";

const quarantineLayer = Layer.unwrap(
	Effect.sync(() =>
		SandboxSidecarQuarantine.layer.pipe(
			Layer.provideMerge(SandboxStateStore.memoryLayer),
			Layer.provide(makeSandboxHostConfigLayer()),
		),
	),
);

const makePrincipal = (
	ownerId: UserId,
	contentHash: string,
	compiledHashes: Readonly<Record<string, string>>,
): SandboxPrincipal =>
	makeUserPrincipal({
		contentHash,
		subject: makeUserSubject(ownerId),
		metadata: { kind: "operation", runtimeImports: [] },
		scriptId: SandboxScriptId.make(testExecutionId("script")),
		pluginRevision: makeUserPluginRevision({ ownerId, compiledHashes }),
	});

const testHash = () => crypto.randomUUID().replaceAll("-", "").padEnd(64, "0");

const sessions = Effect.gen(function* () {
	const quarantine = yield* SandboxSidecarQuarantine;
	const identities = new Set<string>();
	return Effect.fnUntraced(function* (principal: SandboxPrincipal, trust: "user" | "system") {
		const session = yield* quarantine.open(principal, trust);
		for (const identity of session.identities) {
			identities.add(identity);
		}
		return session;
	});
});

layer(Layer.provideMerge(quarantineLayer, BunCrypto.layerSecureRandom))((test) => {
	test.effect(
		"charges agent code to its user and content without plugin ownership",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const open = yield* sessions;
					const userId = UserId.make(testExecutionId("agent-owner"));
					const contentHash = testHash();
					const principal = makeUserPrincipal({
						contentHash,
						pluginRevision: null,
						subject: { userId, type: "agent", accessClass: "standard" },
					});
					const session = yield* open(principal, "user");
					expect(session.identities).toEqual([
						`user:owner:${userId}`,
						`user:owner:${userId}:content:${contentHash}`,
					]);
				}),
			),
		testTimeout,
	);

	test.effect(
		"rejects user-trust quarantine without a plugin revision",
		() =>
			Effect.gen(function* () {
				const quarantine = yield* SandboxSidecarQuarantine;
				const owner = UserId.make(testExecutionId("owner"));
				const hash = testHash();
				const principal = makePrincipal(owner, hash, { entry: hash });
				const revision = makeUserPluginRevision({
					ownerId: owner,
					compiledHashes: { entry: hash },
				});
				for (const rejected of [
					{ ...principal, pluginRevision: null },
					{ ...principal, pluginRevision: { ...revision, ownerId: null } },
					{ ...principal, pluginRevision: { ...revision, scope: "system" as const } },
				]) {
					assertExitFails(
						yield* Effect.exit(quarantine.open(rejected, "user")),
						new SandboxRunError({
							kind: "resource-unavailable",
							message: "Sandbox crash protection unavailable",
						}),
					);
				}
			}),
		testTimeout,
	);
});
