import { expect } from "bun:test";

import { DemoOperationProtected } from "@ryot-io/contract/auth-middleware";
import { badRequest } from "@ryot-io/contract/errors";
import {
	ASSISTANT_DEFAULT_MODEL_LIMITS,
	AssistantError,
} from "@ryot-io/contract/modules/assistant/schemas";
import { UserId } from "@ryot-io/contract/schema/brands";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { layer } from "@voila.dev/effect-bun-test";
import { eq, sql } from "drizzle-orm";
import { Effect, Layer, Option, Redacted } from "effect";

import { PluginConfigEncryptionKey } from "#modules/plugins/configuration/encryption-key";
import { DatabaseSession } from "#platform/db/session";
import { user } from "#schema/tables/auth";
import { pluginConfigEncryptionKey } from "#schema/tables/core";
import { makeAppConfigLayer } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { AssistantProviderConfiguration } from "./provider-configuration";
import { makeAssistantProviderRepository } from "./provider-repository";
import { makeAssistantRepository } from "./repository";

const owner = UserId.make("provider-owner");
const other = UserId.make("provider-other");
const baseUrl = "http://localhost:11434/v1";
const instance = {
	hasApiKey: true,
	imageInput: true,
	contextWindow: 200_000,
	model: "instance-model",
	api: "anthropic" as const,
	source: "instance" as const,
	baseUrl: "https://instance.example/v1",
	maxOutputTokens: ASSISTANT_DEFAULT_MODEL_LIMITS.maxOutputTokens,
};
const database = Layer.effectDiscard(
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		yield* session.run((db) =>
			db.insert(user).values([
				{ id: owner, name: "Owner", email: "provider-owner@example.test" },
				{ id: other, name: "Other", email: "provider-other@example.test" },
			]),
		);
	}),
).pipe(Layer.provideMerge(isolatedDatabaseLayer("assistant_provider")));
const config = makeAppConfigLayer({
	server: {
		assistant: {
			api: instance.api,
			imageInput: instance.imageInput,
			model: Option.some(instance.model),
			baseUrl: Option.some(instance.baseUrl),
			contextWindow: Option.some(instance.contextWindow),
			apiKey: Option.some(Redacted.make("instance-secret")),
		},
	},
});
const dependencies = Layer.mergeAll(database, config);
const services = Layer.mergeAll(
	AssistantProviderConfiguration.layer,
	PluginConfigEncryptionKey.layer,
).pipe(Layer.provideMerge(dependencies));

layer(services)((test) => {
	test.effect(
		"user override wins, omitted key is retained, and removal restores instance settings",
		() =>
			Effect.gen(function* () {
				const providers = yield* AssistantProviderConfiguration;
				const repository = yield* makeAssistantProviderRepository;
				expect(yield* providers.metadata(owner)).toMatchObject(instance);
				yield* providers.configure(owner, "standard", {
					baseUrl,
					imageInput: false,
					model: "user-model",
					apiKey: "user-secret",
					maxOutputTokens: 8_000,
					api: "openai-compatible",
				});
				const original = yield* repository.find(owner);
				assert(original?.encryptedApiKey);
				expect(original.encryptedApiKey.ciphertext).not.toContain("user-secret");
				expect(yield* providers.metadata(owner)).toMatchObject({
					baseUrl,
					source: "user",
					hasApiKey: true,
					imageInput: false,
					model: "user-model",
					maxOutputTokens: 8_000,
					api: "openai-compatible",
					contextWindow: ASSISTANT_DEFAULT_MODEL_LIMITS.contextWindow,
				});
				assertExitFails(
					yield* Effect.exit(
						providers.configure(owner, "standard", {
							baseUrl,
							imageInput: false,
							model: "user-model",
							contextWindow: 8_000,
							maxOutputTokens: 8_000,
							api: "openai-compatible",
						}),
					),
					badRequest(kernelMessage("error.assistant.output-limit-too-high")),
				);
				assertExitFails(
					yield* Effect.exit(
						providers.configure(owner, "standard", {
							imageInput: false,
							model: "gpt-model",
							api: "openai-compatible",
							baseUrl: "https://api.openai.com/v1",
						}),
					),
					badRequest(kernelMessage("error.assistant.provider-openai-api-required")),
				);
				expect(yield* providers.metadata(other)).toMatchObject(instance);
				yield* providers.configure(owner, "standard", {
					baseUrl,
					api: "anthropic",
					imageInput: true,
					model: "changed",
				});
				expect((yield* repository.find(owner))?.encryptedApiKey).toEqual(original.encryptedApiKey);
				expect(yield* providers.metadata(owner)).toMatchObject({
					api: "anthropic",
					imageInput: true,
					model: "changed",
				});
				const effective = yield* providers.effective(owner);
				assert(effective?.apiKey);
				expect(Redacted.value(effective.apiKey)).toBe("user-secret");
				yield* providers.remove(owner, "standard");
				expect(yield* repository.find(owner)).toBeNull();
				expect(yield* providers.metadata(owner)).toMatchObject(instance);
				yield* providers.configure(owner, "standard", {
					api: "openai",
					imageInput: true,
					model: "gpt-model",
					baseUrl: "https://api.openai.com/v1",
				});
				expect(yield* providers.metadata(owner)).toMatchObject({ api: "openai", source: "user" });
				yield* providers.remove(owner, "standard");
			}),
	);
	test.effect(
		"rejects stale submissions, interrupts queued work and fences retries and screenshots",
		() =>
			Effect.gen(function* () {
				const providers = yield* AssistantProviderConfiguration;
				const session = yield* DatabaseSession;
				const turns = yield* makeAssistantRepository;
				const initial = yield* providers.metadata(owner);
				assert(initial);
				const request = { text: "private", requestId: "before-change" };
				const refused = new AssistantError({ reason: { code: "provider-unavailable" } });
				assertExitFails(
					yield* Effect.exit(session.transaction(providers.admit(owner, request))),
					refused,
				);
				const consentId = yield* session.transaction(
					providers.admit(owner, { ...request, approveBinding: initial.binding }),
				);
				const queued = yield* session.transaction(turns.submit(owner, { ...request, consentId }));
				const attempt = yield* providers.authorized(owner, queued);
				assert(attempt);
				expect(attempt.imageInput).toBe(false);
				expect((yield* providers.metadata(other))?.consentId).toBeNull();
				yield* providers.revoke(owner);
				assertExitFails(yield* Effect.exit(attempt.check), refused);
				expect((yield* turns.loadTurn(owner, queued.id))?.turn.status).toBe("interrupted");
				const local = { baseUrl, model: "local", imageInput: true, api: instance.api };
				yield* providers.configure(owner, "standard", { ...local, apiKey: "secret" });
				const personal = yield* providers.metadata(owner);
				assert(personal);
				const id = yield* session.transaction(
					providers.admit(owner, { ...request, approveBinding: personal.binding }),
				);
				const withImages = yield* session.transaction(
					turns.submit(owner, {
						...request,
						consentId: id,
						requestId: "with-images",
						approveScreenshots: true,
					}),
				);
				const images = yield* providers.authorized(owner, withImages);
				assert(images?.imageInput);
				yield* providers.revoke(owner, withImages.conversationId);
				assertExitFails(yield* Effect.exit(images.check), refused);
				expect((yield* providers.metadata(owner))?.consentId).toBe(id);
				const pending = yield* session.transaction(
					turns.submit(owner, { ...request, consentId: id, requestId: "queued-change" }),
				);
				const old = yield* providers.authorized(owner, pending);
				assert(old);
				yield* providers.configure(owner, "standard", { ...local, model: "changed" });
				assertExitFails(yield* Effect.exit(old.check), refused);
				expect((yield* turns.loadTurn(owner, pending.id))?.turn.status).toBe("interrupted");
				assertExitFails(
					yield* Effect.exit(
						session.transaction(providers.admit(owner, { ...request, consentId: id })),
					),
					refused,
				);
				expect((yield* providers.metadata(owner))?.hasApiKey).toBe(true);
				yield* providers.configure(owner, "standard", {
					...local,
					baseUrl: "https://keyless.example",
				});
				expect((yield* providers.metadata(owner))?.hasApiKey).toBe(false);
				yield* providers.remove(owner, "standard");
				expect((yield* providers.metadata(owner))?.consentId).toBeNull();
			}),
	);
	test.effect("invalidates a changed instance default on startup before recovery", () =>
		Effect.gen(function* () {
			const providers = yield* AssistantProviderConfiguration;
			const session = yield* DatabaseSession;
			const repo = yield* makeAssistantProviderRepository;
			const turns = yield* makeAssistantRepository;
			const id = yield* session.transaction(repo.grant(owner, "old-service"));
			const turn = yield* session.transaction(
				turns.submit(owner, { consentId: id, text: "pending", requestId: "before-restart" }),
			);
			yield* providers.invalidateDefaults();
			expect(yield* repo.consent(owner, "old-service")).toBeNull();
			expect((yield* turns.loadTurn(owner, turn.id))?.turn.status).toBe("interrupted");
		}),
	);
	test.effect("allows a keyless local override and refuses demo changes", () =>
		Effect.gen(function* () {
			const providers = yield* AssistantProviderConfiguration;
			const repository = yield* makeAssistantProviderRepository;
			yield* providers.configure(owner, "standard", {
				baseUrl,
				model: "local",
				imageInput: false,
				api: "openai-compatible",
			});
			expect(yield* providers.metadata(owner)).toMatchObject({
				...ASSISTANT_DEFAULT_MODEL_LIMITS,
				baseUrl,
				model: "local",
				source: "user",
				hasApiKey: false,
				imageInput: false,
				api: "openai-compatible",
			});
			expect((yield* repository.find(owner))?.encryptedApiKey).toBeNull();
			for (const work of [
				providers.configure(owner, "demo", {
					baseUrl,
					imageInput: false,
					model: "forbidden",
					api: "openai-compatible",
				}),
				providers.remove(owner, "demo"),
			]) {
				assertExitFails(
					yield* Effect.exit(work),
					new DemoOperationProtected({ reason: { code: "demo-operation-protected" } }),
				);
			}
			expect((yield* repository.find(owner))?.model).toBe("local");
			yield* providers.remove(owner, "standard");
		}),
	);
	test.effect(
		"authenticates ciphertext ownership and refuses regeneration when the retained key is lost",
		() =>
			Effect.gen(function* () {
				const providers = yield* AssistantProviderConfiguration;
				const repository = yield* makeAssistantProviderRepository;
				const session = yield* DatabaseSession;
				const keys = yield* PluginConfigEncryptionKey;
				yield* providers.configure(owner, "standard", {
					baseUrl,
					model: "private",
					imageInput: false,
					apiKey: "owned-secret",
					api: "openai-compatible",
				});
				const original = yield* repository.find(owner);
				assert(original?.encryptedApiKey);
				yield* session.transaction(
					repository.put(other, {
						baseUrl,
						model: "copied",
						api: "openai-compatible",
						encryptedApiKey: original.encryptedApiKey,
					}),
				);
				assertExitFails(
					yield* Effect.exit(providers.effective(other)),
					new AssistantError({ reason: { code: "provider-unavailable" } }),
				);
				yield* session.run((db) => db.delete(pluginConfigEncryptionKey));
				expect((yield* Effect.flip(keys.load)).message).toContain("encryption key is missing");
				expect(yield* session.run((db) => db.select().from(pluginConfigEncryptionKey))).toEqual([]);
				yield* providers.remove(owner, "standard");
				yield* providers.remove(other, "standard");
				expect((yield* keys.load).activeKeyId).not.toBe(original.encryptedApiKey.keyId);
			}),
	);
	test.effect("refuses provider writes after lifecycle retirement starts", () =>
		Effect.gen(function* () {
			const providers = yield* AssistantProviderConfiguration;
			const repository = yield* makeAssistantProviderRepository;
			const session = yield* DatabaseSession;
			yield* session.run((db) =>
				db
					.update(user)
					.set({ retiringAt: sql`now()` })
					.where(eq(user.id, other)),
			);
			expect(
				(yield* Effect.flip(
					providers.configure(other, "standard", {
						baseUrl,
						model: "blocked",
						imageInput: false,
						api: "openai-compatible",
					}),
				)).message,
			).toBe("Mutation command account is being retired");
			expect(yield* repository.find(other)).toBeNull();
			expect((yield* Effect.flip(providers.remove(other, "standard"))).message).toBe(
				"Mutation command account is being retired",
			);
		}),
	);
});
