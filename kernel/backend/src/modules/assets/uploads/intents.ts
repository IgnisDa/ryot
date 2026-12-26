import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import {
	type ManagedAssetLocator,
	UploadBadRequest,
	type UploadCompletion,
	type UploadFailureReason,
	type UploadIntentInput,
} from "@ryot-io/contract/modules/assets/schemas";
import {
	isUploadContentType,
	type UploadContentType,
	uploadContentTypeExtensions,
	uploadMaxBytes,
} from "@ryot-io/contract/modules/assets/upload-policy";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { generateId } from "better-auth";
import { CryptoHasher } from "bun";
import { Clock, Context, DateTime, Duration, Effect, Layer, Stream } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { LocalStorageService } from "#platform/storage/local-storage";
import { SignedTickets, ticketUrl } from "#platform/storage/signed-tickets";
import { TransientValues } from "#platform/transient-values";

import { ManagedAssetsService } from "../storage/managed-assets";
import { ObjectStorageService } from "../storage/object-storage";
import { makeStorageAllowance } from "./allowance";
import { makeUploadIntentsRepository, type UploadIntentRecord } from "./intents-repository";

const UPLOAD_URL_TTL = Duration.minutes(15);
const UPLOAD_TOKEN_TTL = Duration.minutes(15);
const PROCESSING_LEASE = Duration.hours(24);
const CLEANUP_LEASE = Duration.minutes(1);
const TRANSFER_TICKET_PURPOSE = "upload-transfer";

const intentLockKey = (intentId: string) => `upload:lock:${intentId}`;

const uploadError = (reason: UploadFailureReason) => new UploadBadRequest({ reason });

const normalizeContentType = (contentType: string | undefined) =>
	contentType?.split(";")[0]?.trim().toLowerCase() ?? "";

const after = (from: Date, duration: Duration.Duration) =>
	new Date(from.getTime() + Duration.toMillis(duration));

const formatIso = (date: Date) => DateTime.formatIso(DateTime.makeUnsafe(date));

const intentLocator = (intent: UploadIntentRecord): ManagedAssetLocator => ({
	key: intent.objectKey,
	type: intent.provider,
});

const derivativeLocator = (intent: UploadIntentRecord): ManagedAssetLocator => ({
	type: intent.provider,
	key: intent.objectKey.replace(/\.[a-z0-9]+$/, "-derivative$&"),
});

const temporaryDerivative = (intent: UploadIntentRecord) =>
	intent.derivativeKey === null
		? null
		: { key: intent.derivativeKey, locator: derivativeLocator(intent) };

const resolveExtension = (contentType: UploadContentType) =>
	uploadContentTypeExtensions[contentType][0];

const resolveContentType = (contentType: string) => {
	if (!contentType || !isUploadContentType(contentType)) {
		return Effect.fail(uploadError({ contentType, code: "unsupported-file-type" }));
	}
	return Effect.succeed(contentType);
};

const resolveContentTypeFromFileName = (fileName: string) => {
	const extension = fileName.split(".").pop()?.trim().toLowerCase() ?? "";
	const entry = Object.entries(uploadContentTypeExtensions).find(([, exts]) =>
		exts.includes(extension),
	);
	if (!entry || !isUploadContentType(entry[0])) {
		return Effect.fail(uploadError({ extension, code: "unsupported-file-extension" }));
	}
	return Effect.succeed(entry[0]);
};

const resolveIntentContentType = (contentType: string, fileName: string) => {
	const normalized = normalizeContentType(contentType);
	return !normalized || normalized === "application/octet-stream"
		? resolveContentTypeFromFileName(fileName)
		: resolveContentType(normalized);
};

const resolveFileName = (name: string) => {
	const segments = name
		.replace(/[\\/]+$/, "")
		.split(/[\\/]/)
		.filter(Boolean);
	const fileName = segments[segments.length - 1];
	if (!fileName) {
		return Effect.fail(uploadError({ code: "empty-file-name" }));
	}
	return Effect.succeed(fileName);
};

export class UploadIntentsService extends Context.Service<UploadIntentsService>()(
	"@ryot-io/kernel-backend/modules/assets/uploads/intents/UploadIntentsService",
	{
		make: Effect.gen(function* () {
			const intents = yield* makeUploadIntentsRepository;
			const values = yield* TransientValues;
			const session = yield* DatabaseSession;
			const tickets = yield* SignedTickets;
			const allowance = yield* makeStorageAllowance;
			const managedAssets = yield* ManagedAssetsService;
			const objectStorage = yield* ObjectStorageService;
			const localStorage = yield* LocalStorageService;

			const now = Effect.map(Clock.currentTimeMillis, (millis) => new Date(millis));

			const acquireLease = (key: string, ttl: Duration.Duration) =>
				Effect.suspend(() => {
					const owner = generateId();
					return values.setIfAbsent(key, owner, ttl).pipe(
						Effect.map((stored) => (stored ? owner : null)),
						Effect.orDie,
					);
				});
			const releaseLease = (key: string, owner: string) =>
				values.removeIfEquals(key, owner).pipe(Effect.asVoid, Effect.orDie);
			const withIntentLease = <A, E, R>(
				intentId: string,
				ttl: Duration.Duration,
				busy: UploadBadRequest,
				work: (lease: string) => Effect.Effect<A, E, R>,
			) =>
				Effect.gen(function* () {
					const lease = yield* acquireLease(intentLockKey(intentId), ttl);
					if (lease === null) {
						return yield* busy;
					}
					return yield* work(lease).pipe(
						Effect.ensuring(releaseLease(intentLockKey(intentId), lease)),
					);
				});

			const reserveIntent = Effect.fnUntraced(function* (
				userId: UserId,
				input: typeof UploadIntentInput.Type,
			) {
				const fileName = yield* resolveFileName(input.fileName);
				const contentType = yield* resolveIntentContentType(input.contentType, fileName);
				const maxBytes = uploadMaxBytes(input.kind, contentType);
				if (input.size > maxBytes) {
					return yield* uploadError({
						maxBytes,
						actualBytes: input.size,
						code: "upload-too-large",
					});
				}
				const intent: UploadIntentRecord = {
					userId,
					fileName,
					token: null,
					contentType,
					claimId: null,
					kind: input.kind,
					size: input.size,
					id: generateId(),
					state: "pending",
					derivativeKey: null,
					deadline: after(yield* now, UPLOAD_URL_TTL),
					objectKey: `${input.kind}/${generateId()}.${resolveExtension(contentType)}`,
					provider:
						input.kind === "temporary" ? "local" : yield* objectStorage.permanentStorageProvider,
				};
				yield* session.transaction(
					Effect.andThen(allowance.admit(userId, intent.kind, intent.size), intents.insert(intent)),
				);
				return intent;
			});

			const createUploadIntent = Effect.fn("UploadIntentsService.createUploadIntent")(function* (
				user: CurrentUserValue,
				input: typeof UploadIntentInput.Type,
			) {
				const intent = yield* reserveIntent(user.id, input);
				const ticket = yield* tickets.issue(
					{ subject: user.id, resource: intent.id, purpose: TRANSFER_TICKET_PURPOSE },
					UPLOAD_URL_TTL,
				);
				return {
					intentId: intent.id,
					method: "PUT" as const,
					expiresAt: formatIso(intent.deadline),
					headers: { "content-type": intent.contentType },
					uploadUrl: ticketUrl(`uploads/intents/${intent.id}`, ticket),
				};
			});

			const registerPermanentUpload = (intent: UploadIntentRecord, sha256: string) =>
				session
					.transaction(
						Effect.gen(function* () {
							yield* session.acquireUserWriteLock(intent.userId);
							yield* managedAssets.registerManagedAssetInLockedTransaction({
								sha256,
								size: intent.size,
								key: intent.objectKey,
								provider: intent.provider,
								ownerUserId: intent.userId,
								contentType: intent.contentType,
							});
							yield* intents.remove(intent.id);
						}),
					)
					.pipe(
						Effect.catchTag("Conflict", () => Effect.fail(uploadError({ code: "upload-failed" }))),
						Effect.tapError(() =>
							objectStorage.deleteObject(intentLocator(intent)).pipe(Effect.ignore),
						),
						Effect.as(intentLocator(intent)),
					);

			const receiveBytes = (
				intentId: string,
				subject: null | string,
				contentType: string | undefined,
				contentLength: string | undefined,
				stream: Stream.Stream<Uint8Array, unknown>,
			) =>
				withIntentLease(
					intentId,
					UPLOAD_URL_TTL,
					uploadError({ intentId, code: "intent-busy" }),
					Effect.fnUntraced(function* (lease) {
						const intent = yield* intents.get(intentId);
						const receivedAt = yield* now;
						if (intent?.state !== "pending" || intent.deadline <= receivedAt) {
							return yield* uploadError({ intentId, code: "intent-expired" });
						}
						if (subject !== intent.userId) {
							return yield* uploadError({ code: "invalid-upload-target" });
						}
						const actualContentType = normalizeContentType(contentType);
						if (actualContentType !== intent.contentType) {
							return yield* uploadError({
								expected: intent.contentType,
								code: "content-type-mismatch",
								actual: actualContentType || null,
							});
						}
						const declaredBytes = contentLength === undefined ? null : Number(contentLength);
						if (declaredBytes !== null && declaredBytes !== intent.size) {
							return yield* uploadError({
								expectedBytes: intent.size,
								code: "upload-size-mismatch",
								actualBytes: Number.isFinite(declaredBytes) ? declaredBytes : -1,
							});
						}
						const hasher = new CryptoHasher("sha256");
						const received = stream.pipe(
							Stream.mapEffect((chunk) =>
								values.renew(intentLockKey(intentId), lease, UPLOAD_URL_TTL).pipe(
									Effect.orDie,
									Effect.flatMap((renewed) => {
										if (!renewed) {
											return Effect.fail(uploadError({ intentId, code: "intent-expired" }));
										}
										if (intent.kind === "permanent") {
											hasher.update(chunk);
										}
										return Effect.succeed(chunk);
									}),
								),
							),
						);
						yield* objectStorage.writeObject(intentLocator(intent), received, intent.contentType, {
							exactBytes: intent.size,
						});
						if (intent.kind === "permanent") {
							return yield* registerPermanentUpload(intent, hasher.digest("hex"));
						}
						const token = generateId();
						const expiresAt = after(receivedAt, UPLOAD_TOKEN_TTL);
						if (!(yield* intents.complete(intentId, token, expiresAt))) {
							yield* objectStorage.deleteObject(intentLocator(intent)).pipe(Effect.ignore);
							return yield* uploadError({ intentId, code: "intent-expired" });
						}
						return { token, expiresAt: formatIso(expiresAt) } satisfies UploadCompletion;
					}),
				);

			const transferUploadIntent = Effect.fn("UploadIntentsService.transferUploadIntent")(
				function* (
					intentId: string,
					ticket: string,
					contentType: string | undefined,
					contentLength: string | undefined,
					stream: Stream.Stream<Uint8Array, unknown>,
				) {
					const claims = yield* tickets
						.verify(ticket, { resource: intentId, purpose: TRANSFER_TICKET_PURPOSE })
						.pipe(Effect.mapError(() => uploadError({ code: "invalid-upload-target" })));
					return yield* receiveBytes(intentId, claims.subject, contentType, contentLength, stream);
				},
			);

			const uploadBytes = Effect.fn("UploadIntentsService.uploadBytes")(function* (
				user: CurrentUserValue,
				input: Omit<typeof UploadIntentInput.Type, "size">,
				bytes: Uint8Array,
			) {
				const intent = yield* reserveIntent(user.id, { ...input, size: bytes.byteLength });
				return yield* receiveBytes(
					intent.id,
					user.id,
					intent.contentType,
					String(bytes.byteLength),
					Stream.make(bytes),
				);
			});

			const removeIntent = (intent: UploadIntentRecord) =>
				Effect.andThen(
					Effect.andThen(
						objectStorage.deleteObject(intentLocator(intent)),
						intent.kind === "temporary"
							? objectStorage.deleteObject(derivativeLocator(intent))
							: Effect.void,
					),
					intents.remove(intent.id),
				);

			const cleanupPendingIntents = Effect.fn("UploadIntentsService.cleanupPendingIntents")(
				function* (max: number) {
					const cleanupAt = yield* now;
					const intentIds = yield* intents.due(cleanupAt, max);
					yield* Effect.forEach(intentIds, (intentId) =>
						withIntentLease(
							intentId,
							CLEANUP_LEASE,
							uploadError({ intentId, code: "intent-busy" }),
							() =>
								Effect.gen(function* () {
									const intent = yield* intents.get(intentId);
									if (intent && intent.deadline <= cleanupAt) {
										yield* removeIntent(intent);
									}
								}),
						).pipe(
							Effect.catchCause((cause) =>
								Effect.logWarning("upload intent cleanup failed", cause).pipe(
									Effect.annotateLogs({ intentId }),
								),
							),
						),
					);
				},
			);

			const completedTemporaryIntent = Effect.fnUntraced(function* (token: string, userId: UserId) {
				const intent = yield* intents.getByToken(token);
				if (!intent) {
					return yield* uploadError({ code: "token-invalid" });
				}
				if (intent.userId !== userId) {
					return yield* uploadError({ code: "token-forbidden" });
				}
				const checkedAt = yield* now;
				if (
					intent.kind !== "temporary" ||
					intent.state === "pending" ||
					intent.deadline <= checkedAt
				) {
					return yield* uploadError({ code: "token-invalid" });
				}
				return { intent, checkedAt };
			});

			const readTemporaryUpload = Effect.fn("UploadIntentsService.readTemporaryUpload")(function* (
				token: string,
				userId: UserId,
			) {
				const { intent } = yield* completedTemporaryIntent(token, userId);
				return {
					fileName: intent.fileName,
					locator: intentLocator(intent),
					derivative: temporaryDerivative(intent),
				};
			});

			const claimTemporaryUpload = Effect.fn("UploadIntentsService.claimTemporaryUpload")(
				function* (token: string, userId: UserId, claimId: string) {
					const { intent: found } = yield* completedTemporaryIntent(token, userId);
					return yield* withIntentLease(
						found.id,
						CLEANUP_LEASE,
						uploadError({ code: "token-busy" }),
						Effect.fnUntraced(function* () {
							const { intent, checkedAt } = yield* completedTemporaryIntent(token, userId);
							if (intent.state === "claimed" && intent.claimId !== claimId) {
								return yield* uploadError({ code: "token-already-claimed" });
							}
							const resolvedPath = yield* localStorage
								.resolveObjectPath(intent.objectKey)
								.pipe(
									Effect.mapError(() =>
										uploadError({ intentId: intent.id, code: "object-missing" }),
									),
								);
							const leaseExpiresAt =
								intent.state === "claimed" ? intent.deadline : after(checkedAt, PROCESSING_LEASE);
							if (intent.state === "completed") {
								yield* intents.claim(intent.id, claimId, leaseExpiresAt);
							}
							return {
								resolvedPath,
								intentId: intent.id,
								fileName: intent.fileName,
								locator: intentLocator(intent),
								derivative: temporaryDerivative(intent),
								leaseExpiresAt: formatIso(leaseExpiresAt),
							};
						}),
					);
				},
			);

			// The earlier key is cleared before the object is replaced, so a key never describes another derivative's bytes.
			const storeTemporaryDerivative = Effect.fn("UploadIntentsService.storeTemporaryDerivative")(
				function* (token: string, userId: UserId, key: string, bytes: Uint8Array) {
					const { intent: found } = yield* completedTemporaryIntent(token, userId);
					yield* withIntentLease(
						found.id,
						CLEANUP_LEASE,
						uploadError({ code: "token-busy" }),
						Effect.fnUntraced(function* () {
							const { intent } = yield* completedTemporaryIntent(token, userId);
							if (intent.state !== "completed") {
								return;
							}
							if (intent.derivativeKey !== null) {
								yield* intents.setDerivativeKey(intent.id, null);
							}
							yield* objectStorage.writeObject(
								derivativeLocator(intent),
								Stream.make(bytes),
								"application/octet-stream",
								{ exactBytes: bytes.byteLength },
							);
							yield* intents.setDerivativeKey(intent.id, key);
						}),
					);
				},
			);

			const deleteTemporaryUpload = Effect.fn("UploadIntentsService.deleteTemporaryUpload")(
				function* (intentId: string) {
					yield* withIntentLease(
						intentId,
						CLEANUP_LEASE,
						uploadError({ intentId, code: "intent-busy" }),
						() =>
							Effect.gen(function* () {
								const intent = yield* intents.get(intentId);
								if (intent) {
									yield* removeIntent(intent);
								}
							}),
					);
				},
			);

			return {
				uploadBytes,
				createUploadIntent,
				readTemporaryUpload,
				transferUploadIntent,
				claimTemporaryUpload,
				deleteTemporaryUpload,
				cleanupPendingIntents,
				storeTemporaryDerivative,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
