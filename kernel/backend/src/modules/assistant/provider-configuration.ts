import { DemoOperationProtected } from "@ryot-io/contract/auth-middleware";
import { badRequest } from "@ryot-io/contract/errors";
import {
	ASSISTANT_DEFAULT_MODEL_LIMITS,
	AssistantError,
	assistantModelLimitsValid,
	type AssistantProviderMetadata,
	ConfigureAssistantProviderBody,
	requiresOpenAiApi,
	type SubmitAssistantTurnBody,
} from "@ryot-io/contract/modules/assistant/schemas";
import { UserId } from "@ryot-io/contract/schema/brands";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { Context, Effect, Layer, Option, Redacted, Result, Schema } from "effect";

import { makeAccountAdmission } from "#modules/mutations/account-admission";
import { PluginConfigEncryptionKey } from "#modules/plugins/configuration/encryption-key";
import { parseHttpBaseUrl } from "#platform/config/http-base-url";
import { AppConfig } from "#platform/config/service";
import { DatabaseSession } from "#platform/db/session";

import { makeAssistantProviderRepository } from "./provider-repository";
import { makeAssistantRepository } from "./repository";

export type AssistantProvider = { readonly apiKey: undefined | Redacted.Redacted } & Omit<
	AssistantProviderMetadata,
	"binding" | "hasApiKey" | "consentId" | "screenshotConversations"
>;
const bindingFor = (p: AssistantProvider) =>
	sha256Hex(JSON.stringify([p.baseUrl, p.api, p.model, p.source, p.imageInput]));
const context = "ryot/assistant/provider-api-key";
const attribution = (userId: UserId) => ({ userId });
const unavailable = () => new AssistantError({ reason: { code: "provider-unavailable" } });
const requireMutable = (accessClass: "demo" | "standard") =>
	accessClass === "demo"
		? Effect.fail(new DemoOperationProtected({ reason: { code: "demo-operation-protected" } }))
		: Effect.void;

const validateAssistantProviderUrl = (baseUrl: string) => {
	const parsed = parseHttpBaseUrl(baseUrl);
	return Result.isSuccess(parsed)
		? Effect.succeed(parsed.success)
		: Effect.fail(badRequest(kernelMessage("error.assistant.provider-base-url-invalid")));
};

export class AssistantProviderConfiguration extends Context.Service<AssistantProviderConfiguration>()(
	"@ryot-io/kernel-backend/modules/assistant/provider-configuration/AssistantProviderConfiguration",
	{
		make: Effect.gen(function* () {
			const turns = yield* makeAssistantRepository;
			const repository = yield* makeAssistantProviderRepository;
			const session = yield* DatabaseSession;
			const admission = yield* makeAccountAdmission;
			const keys = yield* PluginConfigEncryptionKey;
			const config = (yield* AppConfig).server.assistant;
			const instance: null | AssistantProvider =
				Option.isNone(config.baseUrl) || Option.isNone(config.model)
					? null
					: {
							api: config.api,
							source: "instance",
							model: config.model.value,
							imageInput: config.imageInput,
							apiKey: Option.getOrUndefined(config.apiKey),
							baseUrl: config.baseUrl.value.replace(/\/+$/, ""),
							contextWindow: Option.getOrElse(
								config.contextWindow,
								() => ASSISTANT_DEFAULT_MODEL_LIMITS.contextWindow,
							),
							maxOutputTokens: Option.getOrElse(
								config.maxOutputTokens,
								() => ASSISTANT_DEFAULT_MODEL_LIMITS.maxOutputTokens,
							),
						};
			const effective = Effect.fn(function* (
				userId: UserId,
			): Effect.fn.Return<
				null | AssistantProvider,
				AssistantError | Effect.Error<ReturnType<typeof repository.find>>
			> {
				const row = yield* repository.find(userId);
				if (row !== null) {
					const ciphertext = row.encryptedApiKey;
					const apiKey =
						ciphertext === null
							? undefined
							: yield* Effect.gen(function* () {
									const encryption = yield* keys.load;
									return Redacted.make(
										yield* encryption.decryptWithSubkey(context, ciphertext, attribution(userId)),
									);
								}).pipe(Effect.mapError(unavailable));
					return {
						apiKey,
						api: row.api,
						source: "user",
						model: row.model,
						baseUrl: row.baseUrl,
						imageInput: row.imageInput,
						contextWindow: row.contextWindow ?? ASSISTANT_DEFAULT_MODEL_LIMITS.contextWindow,
						maxOutputTokens: row.maxOutputTokens ?? ASSISTANT_DEFAULT_MODEL_LIMITS.maxOutputTokens,
					};
				}
				return instance;
			});
			const metadata = Effect.fn(function* (
				userId: UserId,
			): Effect.fn.Return<
				null | AssistantProviderMetadata,
				Effect.Error<ReturnType<typeof effective>>
			> {
				const provider = yield* effective(userId);
				if (!provider) {
					return null;
				}
				const binding = bindingFor(provider);
				const consentId = yield* repository.consent(userId, binding);
				return {
					binding,
					consentId,
					api: provider.api,
					model: provider.model,
					source: provider.source,
					baseUrl: provider.baseUrl,
					imageInput: provider.imageInput,
					contextWindow: provider.contextWindow,
					hasApiKey: provider.apiKey !== undefined,
					maxOutputTokens: provider.maxOutputTokens,
					screenshotConversations:
						consentId === null ? [] : yield* repository.screenshots(userId, consentId),
				};
			});
			const clear = Effect.fn(function* (userId: UserId, conversationId?: string) {
				const waiting = yield* turns.stopSharing(userId, conversationId);
				yield* repository.revoke(userId, conversationId);
				return waiting;
			});
			const revoke = Effect.fn(function* (userId: UserId, conversationId?: string) {
				return yield* session.transaction(
					Effect.gen(function* () {
						yield* session.acquireUserWriteLock(userId);
						yield* admission.admitAccount(userId);
						return yield* clear(userId, conversationId);
					}),
				);
			});
			const invalidateDefaults = Effect.fn(function* () {
				const waiting = [];
				const stale = yield* repository.staleDefaults(
					instance === null ? null : bindingFor(instance),
				);
				for (const row of stale) {
					waiting.push(...(yield* revoke(UserId.make(row.userId))));
				}
				return waiting;
			});
			const admit = Effect.fn(function* (userId: UserId, input: SubmitAssistantTurnBody) {
				yield* session.acquireUserWriteLock(userId);
				const current = yield* metadata(userId);
				if (!current) {
					return yield* unavailable();
				}
				if (input.approveBinding !== current.binding && input.consentId !== current.consentId) {
					return yield* unavailable();
				}
				if (
					(input.capture || input.approveScreenshots) &&
					(!current.imageInput ||
						(!input.approveScreenshots &&
							!current.screenshotConversations.includes(input.conversationId ?? "")))
				) {
					return yield* unavailable();
				}
				if (current.consentId !== null) {
					return current.consentId;
				}
				return yield* repository.grant(userId, current.binding);
			});
			const authorized = Effect.fn(function* (
				userId: UserId,
				turn: { conversationId: string; consentId: null | string },
			) {
				const provider = yield* effective(userId);
				if (!provider || !turn.consentId) {
					return null;
				}
				const id = turn.consentId;
				const binding = bindingFor(provider);
				const imageInput =
					provider.imageInput &&
					(yield* repository.screenshots(userId, id)).includes(turn.conversationId);
				const check = Effect.gen(function* () {
					const current = yield* effective(userId);
					if (
						!current ||
						bindingFor(current) !== binding ||
						(yield* repository.consent(userId, binding)) !== id
					) {
						return yield* unavailable();
					}
					if (
						imageInput &&
						!(yield* repository.screenshots(userId, id)).includes(turn.conversationId)
					) {
						return yield* unavailable();
					}
					return undefined;
				});
				yield* check;
				return { ...provider, check, imageInput };
			});
			const configure = Effect.fn(function* (
				userId: UserId,
				accessClass: "demo" | "standard",
				input: ConfigureAssistantProviderBody,
			) {
				yield* requireMutable(accessClass);
				const validated = yield* Schema.decodeEffect(ConfigureAssistantProviderBody)(input);
				const baseUrl = yield* validateAssistantProviderUrl(validated.baseUrl);
				if (requiresOpenAiApi(validated.api, baseUrl)) {
					return yield* badRequest(kernelMessage("error.assistant.provider-openai-api-required"));
				}
				const contextWindow = validated.contextWindow ?? null;
				const maxOutputTokens = validated.maxOutputTokens ?? null;
				if (
					!assistantModelLimitsValid({
						contextWindow: contextWindow ?? ASSISTANT_DEFAULT_MODEL_LIMITS.contextWindow,
						maxOutputTokens: maxOutputTokens ?? ASSISTANT_DEFAULT_MODEL_LIMITS.maxOutputTokens,
					})
				) {
					return yield* badRequest(kernelMessage("error.assistant.output-limit-too-high"));
				}
				return yield* session.transaction(
					Effect.gen(function* () {
						yield* session.acquireUserWriteLock(userId);
						yield* admission.admitAccount(userId);
						const previous = yield* repository.find(userId);
						const suppliedKey = validated.apiKey;
						const waiting =
							!previous ||
							previous.baseUrl !== baseUrl ||
							previous.api !== validated.api ||
							previous.model !== validated.model ||
							previous.imageInput !== validated.imageInput
								? yield* clear(userId)
								: [];
						let encryptedApiKey = previous?.baseUrl === baseUrl ? previous.encryptedApiKey : null;
						if (suppliedKey !== undefined) {
							const encryption = yield* keys.load;
							encryptedApiKey = yield* encryption.encryptWithSubkey(
								context,
								suppliedKey,
								attribution(userId),
							);
						}
						yield* repository.put(userId, {
							baseUrl,
							contextWindow,
							encryptedApiKey,
							maxOutputTokens,
							api: validated.api,
							model: validated.model,
							imageInput: validated.imageInput,
						});
						return waiting;
					}),
				);
			});
			const remove = Effect.fn(function* (userId: UserId, accessClass: "demo" | "standard") {
				yield* requireMutable(accessClass);
				return yield* session.transaction(
					Effect.gen(function* () {
						yield* session.acquireUserWriteLock(userId);
						yield* admission.admitAccount(userId);
						yield* repository.remove(userId);
						return yield* clear(userId);
					}),
				);
			});
			return {
				admit,
				revoke,
				remove,
				metadata,
				effective,
				configure,
				authorized,
				invalidateDefaults,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(PluginConfigEncryptionKey.layer),
	);
}
