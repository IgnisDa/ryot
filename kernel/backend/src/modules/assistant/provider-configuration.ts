import { DemoOperationProtected } from "@ryot-io/contract/auth-middleware";
import { badRequest } from "@ryot-io/contract/errors";
import {
	ASSISTANT_DEFAULT_MODEL_LIMITS,
	AssistantError,
	assistantModelLimitsValid,
	type AssistantProviderMetadata,
	ConfigureAssistantProviderBody,
} from "@ryot-io/contract/modules/assistant/schemas";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Context, Effect, Layer, Option, Redacted, Result, Schema } from "effect";

import { AccountAdmission } from "#modules/mutations/account-admission";
import { PluginConfigEncryptionKey } from "#modules/plugins/configuration/encryption-key";
import { parseHttpBaseUrl } from "#platform/config/http-base-url";
import { AppConfig } from "#platform/config/service";
import { DatabaseSession } from "#platform/db/session";

import { AssistantProviderRepository } from "./provider-repository";

export type AssistantProvider = Omit<AssistantProviderMetadata, "hasApiKey"> & {
	readonly apiKey: undefined | Redacted.Redacted;
};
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
			const repository = yield* AssistantProviderRepository;
			const session = yield* DatabaseSession;
			const admission = yield* AccountAdmission.make;
			const keys = yield* PluginConfigEncryptionKey;
			const config = (yield* AppConfig).server.assistant;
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
				if (Option.isNone(config.baseUrl) || Option.isNone(config.model)) {
					return null;
				}
				return {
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
			});
			const metadata = Effect.fn(function* (
				userId: UserId,
			): Effect.fn.Return<
				null | AssistantProviderMetadata,
				Effect.Error<ReturnType<typeof effective>>
			> {
				const provider = yield* effective(userId);
				return provider === null
					? null
					: {
							api: provider.api,
							model: provider.model,
							source: provider.source,
							baseUrl: provider.baseUrl,
							imageInput: provider.imageInput,
							contextWindow: provider.contextWindow,
							hasApiKey: provider.apiKey !== undefined,
							maxOutputTokens: provider.maxOutputTokens,
						};
			});
			const configure = Effect.fn(function* (
				userId: UserId,
				accessClass: "demo" | "standard",
				input: ConfigureAssistantProviderBody,
			) {
				yield* requireMutable(accessClass);
				const validated = yield* Schema.decodeEffect(ConfigureAssistantProviderBody)(input);
				const baseUrl = yield* validateAssistantProviderUrl(validated.baseUrl);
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
				yield* session.transaction(
					Effect.gen(function* () {
						yield* session.acquireUserWriteLock(userId);
						yield* admission.admitAccount(userId);
						const previous = yield* repository.find(userId);
						const suppliedKey = validated.apiKey;
						let encryptedApiKey = previous?.encryptedApiKey ?? null;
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
					}),
				);
				return yield* Effect.void;
			});
			const remove = Effect.fn(function* (userId: UserId, accessClass: "demo" | "standard") {
				yield* requireMutable(accessClass);
				yield* session.transaction(
					Effect.gen(function* () {
						yield* session.acquireUserWriteLock(userId);
						yield* admission.admitAccount(userId);
						yield* repository.remove(userId);
					}),
				);
			});
			return { remove, metadata, effective, configure };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(AssistantProviderRepository.layer),
		Layer.provide(PluginConfigEncryptionKey.layer),
	);
}
