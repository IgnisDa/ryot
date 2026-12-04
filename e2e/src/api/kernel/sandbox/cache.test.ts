import { providerOperationScriptSlug } from "@ryot-app/contract/modules/plugins/provider-inputs";
import type { SandboxScriptId } from "@ryot-app/contract/schema/brands";
import { randomUuid } from "@ryot-app/testing/random";
import { Effect } from "effect";

import {
	cacheSandboxSource,
	type Client,
	createAuthenticatedClient,
	enqueueSandboxScript,
	installSandboxScriptScoped,
	installTestPluginBundle,
	pollSandboxResult,
	requireCompletedSandboxValue,
	uninstallTestPlugin,
} from "~/fixtures/kernel";
import { manifestText } from "~/fixtures/kernel/manifest-text";
import {
	assertPresent,
	assertTaggedError,
	requireArray,
	requireObjectRecord,
} from "~/support/assertions";
import { describe, expect, it } from "~/support/effect-test";

const providerCacheSource = (input: { key: string; slug: string; value: string }) => `
import { Effect } from "@ryot-app/plugin-kit/effect";
import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

export default defineProvider({
  slug: ${JSON.stringify(input.slug)},
  entitySchema: ${JSON.stringify(`${input.slug}-entity`)},
  name: { key: "cache.provider" },
  information: { source: "e2e" },
  operations: {
    details: ({ externalId }, host) => Effect.gen(function* () {
      yield* host.setCachedValue(${JSON.stringify(input.key)}, ${JSON.stringify(input.value)}, 60);
      return { name: externalId, properties: {} };
    }),
    search: (_input, host) => Effect.gen(function* () {
      const data = yield* host.getCachedValue(${JSON.stringify(input.key)});
      return {
        items: typeof data === "string"
          ? [{ externalId: "cached", title: data }]
          : [],
      };
    }),
  },
});
`;

const installCacheProviderScoped = (client: Client, key: string, value: string) => {
	const providerSlug = `cache-provider-${crypto.randomUUID()}`;
	const entitySchemaSlug = `${providerSlug}-entity`;
	const entry = `backend/providers/${providerSlug}/provider.sandbox.ts`;
	return Effect.acquireRelease(
		installTestPluginBundle({
			client,
			configSchema: { fields: {}, unknownKeys: "strict" },
			files: { [entry]: providerCacheSource({ key, value, slug: providerSlug }) },
			providers: [
				{
					slug: providerSlug,
					information: { source: "e2e" },
					name: manifestText("Cache provider"),
					rootEntitySchemaSlug: entitySchemaSlug,
				},
			],
			entitySchemas: [
				{
					icon: "box",
					eventSchemas: [],
					slug: entitySchemaSlug,
					name: manifestText("Cache entity"),
					propertiesSchema: { fields: {}, unknownKeys: "strict" },
				},
			],
			scripts: [
				{
					entry,
					kind: "provider",
					slug: providerSlug,
					name: providerSlug,
					requiredPluginConfigKeys: [],
					providerOperations: ["details", "search"],
					capabilities: ["getCachedValue", "setCachedValue"],
				},
			],
		}),
		uninstallTestPlugin,
	);
};

const runProviderCache = (userId: string, scriptId: SandboxScriptId) =>
	Effect.gen(function* () {
		const { jobId } = yield* enqueueSandboxScript(userId, {
			scriptId,
			lane: "interactive",
			context: { operation: "search", input: { page: 1, pageSize: 1, query: "cache" } },
		});
		return yield* pollSandboxResult(userId, jobId);
	});

const readProviderCache = (userId: string, scriptId: SandboxScriptId) =>
	Effect.gen(function* () {
		const result = requireObjectRecord(
			requireCompletedSandboxValue(yield* runProviderCache(userId, scriptId)),
			"Expected provider cache read result to be an object",
		);
		return requireArray(result.items, "Expected provider cache items to be an array");
	});

describe("sandbox cache functions", () => {
	it.live(
		"setCachedValue stores a value that getCachedValue retrieves within the same script",
		() =>
			Effect.gen(function* () {
				const { client, userId } = yield* createAuthenticatedClient();
				const cacheKey = `cache-test-${yield* randomUuid}`;
				const slug = `cache-round-trip-${yield* randomUuid}`;
				const { scriptId } = yield* installSandboxScriptScoped({
					slug,
					client,
					name: "cache-round-trip",
					capabilities: ["setCachedValue", "getCachedValue"],
					source: cacheSandboxSource({
						slug,
						key: cacheKey,
						ttlSeconds: 60,
						value: { value: 42 },
						operation: "roundTrip",
						name: "cache-round-trip",
					}),
				});
				const { jobId } = yield* enqueueSandboxScript(userId, { scriptId, lane: "interactive" });

				const value = requireObjectRecord(
					requireCompletedSandboxValue(yield* pollSandboxResult(userId, jobId)),
					"Expected cache write result to be an object",
				);
				expect(value.success).toBe(true);
				expect(value.data).toEqual({ value: 42 });
			}),
	);

	it.live("getCachedValue returns null for a key that was never set", () =>
		Effect.gen(function* () {
			const { client, userId } = yield* createAuthenticatedClient();
			const missingKey = `cache-missing-${yield* randomUuid}`;
			const slug = `cache-miss-${yield* randomUuid}`;
			const { scriptId } = yield* installSandboxScriptScoped({
				slug,
				client,
				name: "cache-miss",
				capabilities: ["getCachedValue"],
				source: cacheSandboxSource({ slug, key: missingKey, operation: "get", name: "cache-miss" }),
			});
			const { jobId } = yield* enqueueSandboxScript(userId, { scriptId, lane: "interactive" });

			const value = requireObjectRecord(
				requireCompletedSandboxValue(yield* pollSandboxResult(userId, jobId)),
				"Expected cache miss result to be an object",
			);
			expect(value.success).toBe(true);
			expect(value.data).toBeNull();
		}),
	);

	it.live("claimPersistentValue persists an atomic claim across executions", () =>
		Effect.gen(function* () {
			const { client, userId } = yield* createAuthenticatedClient();
			const cacheKey = `persistent-cache-test-${yield* randomUuid}`;
			const slug = `persistent-cache-${yield* randomUuid}`;
			const { scriptId } = yield* installSandboxScriptScoped({
				slug,
				client,
				name: "persistent-cache",
				capabilities: ["claimPersistentValue"],
				source: cacheSandboxSource({
					slug,
					key: cacheKey,
					ttlSeconds: 60,
					name: "persistent-cache",
					operation: "claimPersistent",
					value: { owner: "first-execution" },
				}),
			});

			const first = yield* enqueueSandboxScript(userId, { scriptId, lane: "interactive" });
			const firstValue = requireObjectRecord(
				requireCompletedSandboxValue(yield* pollSandboxResult(userId, first.jobId)),
				"Expected first persistent claim result to be an object",
			);
			expect(firstValue.data).toEqual({ claimed: true });

			const second = yield* enqueueSandboxScript(userId, { scriptId, lane: "interactive" });
			const secondValue = requireObjectRecord(
				requireCompletedSandboxValue(yield* pollSandboxResult(userId, second.jobId)),
				"Expected second persistent claim result to be an object",
			);
			expect(secondValue.data).toEqual({ claimed: false, value: { owner: "first-execution" } });
		}),
	);

	it.live("provider operations share cache while users and providers remain isolated", () =>
		Effect.gen(function* () {
			const { client: clientA, userId: userIdA } = yield* createAuthenticatedClient();
			const { client: clientB, userId: userIdB } = yield* createAuthenticatedClient();
			const key = `provider-cache-${yield* randomUuid}`;
			const cachedValue = `private-${yield* randomUuid}`;
			const providerA = yield* installCacheProviderScoped(clientA, key, cachedValue);
			const providerB = yield* installCacheProviderScoped(clientB, key, "other-provider-value");
			const operationScriptId = (provider: typeof providerA, operation: "search" | "details") =>
				provider.scriptIds[
					providerOperationScriptSlug(provider.manifest.providers[0]?.slug ?? "", operation)
				];
			const scriptId = operationScriptId(providerA, "details");
			const searchScriptId = operationScriptId(providerA, "search");
			const otherProviderScriptId = operationScriptId(providerB, "search");
			assertPresent(scriptId, "Expected provider cache script ID");
			assertPresent(searchScriptId, "Expected provider cache search script ID");
			assertPresent(otherProviderScriptId, "Expected other provider cache script ID");
			const { jobId: writeJobId } = yield* enqueueSandboxScript(userIdA, {
				scriptId,
				lane: "interactive",
				context: { operation: "details", input: { externalId: "cache-writer" } },
			});
			requireCompletedSandboxValue(yield* pollSandboxResult(userIdA, writeJobId));

			const sharedItems = yield* readProviderCache(userIdA, searchScriptId);
			const sharedItem = requireObjectRecord(sharedItems[0], "Expected provider cache item");
			expect(sharedItem.title).toBe(cachedValue);
			expect(yield* readProviderCache(userIdB, otherProviderScriptId)).toEqual([]);

			for (const [userId, foreignScriptId] of [
				[userIdB, searchScriptId],
				[userIdA, otherProviderScriptId],
			] as const) {
				const failure = yield* Effect.flip(
					enqueueSandboxScript(userId, {
						lane: "interactive",
						scriptId: foreignScriptId,
						context: { operation: "search", input: { page: 1, pageSize: 1, query: "cache" } },
					}),
				);
				assertTaggedError(failure, "TestSupportNotFound");
				expect(failure.reason.code).toBe("resource-not-found");
			}
		}),
	);
});
