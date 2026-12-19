import { expect } from "bun:test";

import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import {
	type ManagedAssetLocator,
	UploadBadRequest,
} from "@ryot-io/contract/modules/assets/schemas";
import {
	UPLOAD_MAX_ARCHIVE_BYTES,
	UPLOAD_MAX_FILE_BYTES,
} from "@ryot-io/contract/modules/assets/upload-policy";
import { UserId } from "@ryot-io/contract/schema/brands";
import { UTC } from "@ryot-io/contract/schema/time-zone";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, Deferred, Effect, Fiber, Layer, Option, Redacted, Ref, Stream } from "effect";
import { TestClock } from "effect/testing";

import { insertManagedAsset } from "#lib/domain/managed-asset-writes.test-support";
import { LifecycleWriteGuard } from "#modules/accounts/auth/lifecycle-write-guard";
import { DatabaseSession } from "#platform/db/session";
import { deleteFailed } from "#platform/storage/errors";
import { HmacSigner } from "#platform/storage/hmac-signer";
import { LocalStorageService } from "#platform/storage/local-storage";
import { SignedTickets } from "#platform/storage/signed-tickets";
import { TransientValues } from "#platform/transient-values";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { ManagedAssetsService } from "../storage/managed-assets";
import { ManagedAssetsRepository } from "../storage/managed-assets-repository";
import { ObjectStorageService } from "../storage/object-storage";
import { StorageAllowance } from "./allowance";
import { UploadIntentsService } from "./intents";
import { UploadIntentsRepository } from "./intents-repository";

const user: CurrentUserValue = {
	image: null,
	name: "Test User",
	email: "user@example.com",
	id: UserId.make("user-id"),
	preferences: {
		weekStart: null,
		interfaceLocale: null,
		contentLanguage: null,
		reportingTimeZone: UTC,
		ratingScale: "hundred",
		disableIntegrations: false,
	},
};

const bytes = new Uint8Array([1, 2, 3]);
const png = { fileName: "photo.png", size: bytes.byteLength, contentType: "image/png" };

type Written = { readonly key: string; readonly bytes: ReadonlyArray<number> };

class FakeUploadStore extends Context.Service<
	FakeUploadStore,
	{
		readonly awaitWrite: Effect.Effect<void>;
		readonly releaseWrite: Effect.Effect<boolean>;
		readonly writes: Effect.Effect<ReadonlyArray<Written>>;
		readonly deletedObjects: Effect.Effect<ReadonlyArray<ManagedAssetLocator>>;
		readonly registrations: Effect.Effect<ReadonlyArray<{ key: string; sha256: string }>>;
	}
>()("@ryot-io/kernel-backend/modules/assets/uploads/intents.integration.test/FakeUploadStore") {}

const append = <A>(ref: Ref.Ref<ReadonlyArray<A>>, value: A) =>
	Ref.update(ref, (all) => [...all, value]);

const makeUploadIntentsLayer = (
	options: {
		readonly quotaBytes?: number;
		readonly blockWrite?: boolean;
		readonly lifecycleActive?: boolean;
		readonly provider?: "s3" | "local";
		readonly objectDeletionFails?: boolean;
	} = {},
) =>
	UploadIntentsService.layer.pipe(
		Layer.provideMerge(StorageAllowance.layer),
		Layer.provideMerge(
			Layer.unwrap(
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					yield* session.run((db) =>
						db.insert(tables.user).values({ id: user.id, name: user.name, email: user.email }),
					);
					const writes = yield* Ref.make<ReadonlyArray<Written>>([]);
					const registrations = yield* Ref.make<ReadonlyArray<{ key: string; sha256: string }>>([]);
					const deletedObjects = yield* Ref.make<ReadonlyArray<ManagedAssetLocator>>([]);
					const writeEntered = yield* Deferred.make<void>();
					const writeReleased = yield* Deferred.make<void>();
					return Layer.mergeAll(
						Layer.succeed(FakeUploadStore, {
							writes: Ref.get(writes),
							registrations: Ref.get(registrations),
							deletedObjects: Ref.get(deletedObjects),
							awaitWrite: Deferred.await(writeEntered),
							releaseWrite: Deferred.succeed(writeReleased, undefined),
						}),
						Layer.succeed(LifecycleWriteGuard, {
							isActive: () => Effect.succeed(options.lifecycleActive ?? false),
						}),
						Layer.mock(ManagedAssetsService)({
							registerManagedAssetInLockedTransaction: (input) =>
								append(registrations, { key: input.key, sha256: input.sha256 }).pipe(
									Effect.as({ ...input, retiredAt: null, createdAt: new Date(0) }),
								),
						}),
						Layer.mock(LocalStorageService)({
							resolveObjectPath: (key) => Effect.succeed(`/isolated-test/${key}`),
						}),
						Layer.mock(ObjectStorageService)({
							permanentStorageProvider: Effect.succeed(options.provider ?? "local"),
							deleteObject: (locator) =>
								append(deletedObjects, locator).pipe(
									Effect.andThen(
										options.objectDeletionFails ? Effect.fail(deleteFailed()) : Effect.void,
									),
								),
							writeObject: (locator, stream) =>
								Effect.gen(function* () {
									if (options.blockWrite) {
										yield* Deferred.succeed(writeEntered, undefined);
										yield* Deferred.await(writeReleased);
									}
									const chunks = yield* Stream.runCollect(stream).pipe(
										Effect.mapError(
											() => new UploadBadRequest({ reason: { code: "upload-failed" } }),
										),
									);
									yield* append(writes, {
										key: locator.key,
										bytes: Array.from(chunks).flatMap((chunk) => Array.from(chunk)),
									});
								}),
						}),
					);
				}),
			),
		),
		Layer.provideMerge(
			Layer.mergeAll(
				TransientValues.layer,
				UploadIntentsRepository.layer,
				ManagedAssetsRepository.layer,
				SignedTickets.layer.pipe(Layer.provide(HmacSigner.layer)),
			),
		),
		Layer.provideMerge(isolatedDatabaseLayer("upload_intents")),
		Layer.provideMerge(
			makeAppConfigLayer({
				server: { adminAccessToken: Redacted.make("upload-intents-test-secret") },
				fileStorage: { userQuotaBytes: Option.fromUndefinedOr(options.quotaBytes) },
			}),
		),
	);

const ticketOf = (uploadUrl: string) => {
	const ticket = new URL(uploadUrl, "http://ryot.invalid").searchParams.get("ticket");
	assert(ticket);
	return ticket;
};

const transfer = (
	intent: { readonly intentId: string; readonly uploadUrl: string },
	overrides: { body?: Uint8Array; contentType?: string; contentLength?: string } = {},
) =>
	Effect.flatMap(UploadIntentsService, (service) =>
		service.transferUploadIntent(
			intent.intentId,
			ticketOf(intent.uploadUrl),
			overrides.contentType ?? "image/png",
			overrides.contentLength ?? String((overrides.body ?? bytes).byteLength),
			Stream.make(overrides.body ?? bytes),
		),
	);

const storedIntent = (intentId: string) =>
	Effect.flatMap(UploadIntentsRepository, (repository) => repository.get(intentId));

layer(makeUploadIntentsLayer())((test) => {
	test.effect(
		"reserves a sized permanent intent behind a ticketed upload URL",
		() =>
			Effect.gen(function* () {
				const service = yield* UploadIntentsService;
				const result = yield* service.createUploadIntent(user, { ...png, kind: "permanent" });
				expect(result.uploadUrl).toMatch(
					new RegExp(`^uploads/intents/${result.intentId}\\?ticket=`),
				);
				const stored = yield* storedIntent(result.intentId);
				expect(stored).toMatchObject({
					size: 3,
					userId: user.id,
					state: "pending",
					provider: "local",
					kind: "permanent",
				});
				expect(stored?.deadline.getTime()).toBe(900_000);
				assertExitFails(
					yield* Effect.exit(
						service.createUploadIntent(user, {
							...png,
							kind: "permanent",
							size: UPLOAD_MAX_FILE_BYTES + 1,
						}),
					),
					new UploadBadRequest({
						reason: {
							code: "upload-too-large",
							maxBytes: UPLOAD_MAX_FILE_BYTES,
							actualBytes: UPLOAD_MAX_FILE_BYTES + 1,
						},
					}),
				);
			}),
		testTimeout,
	);
});

layer(makeUploadIntentsLayer({ quotaBytes: 10 }))((test) => {
	test.effect(
		"admits permanent intents against stored assets and open reservations until expiry frees them",
		() =>
			Effect.gen(function* () {
				const service = yield* UploadIntentsService;
				yield* insertManagedAsset(user.id);
				yield* service.createUploadIntent(user, { ...png, size: 6, kind: "permanent" });
				assertExitFails(
					yield* Effect.exit(
						service.createUploadIntent(user, { ...png, size: 4, kind: "permanent" }),
					),
					new UploadBadRequest({
						reason: {
							usedBytes: 7,
							limitBytes: 10,
							kind: "permanent",
							requestedBytes: 4,
							code: "storage-quota-exceeded",
						},
					}),
				);
				yield* service.createUploadIntent(user, { ...png, size: 4, kind: "temporary" });
				yield* TestClock.adjust("900 seconds");
				yield* service.cleanupPendingIntents(100);
				yield* service.createUploadIntent(user, { ...png, size: 4, kind: "permanent" });
			}),
		testTimeout,
	);

	test.effect(
		"bounds temporary reservations by their own allowance",
		() =>
			Effect.gen(function* () {
				const service = yield* UploadIntentsService;
				const archive = {
					fileName: "backup.zip",
					kind: "temporary" as const,
					size: UPLOAD_MAX_ARCHIVE_BYTES,
					contentType: "application/zip",
				};
				yield* service.createUploadIntent(user, archive);
				yield* service.createUploadIntent(user, archive);
				assertExitFails(
					yield* Effect.exit(service.createUploadIntent(user, archive)),
					new UploadBadRequest({
						reason: {
							kind: "temporary",
							code: "storage-quota-exceeded",
							usedBytes: 2 * UPLOAD_MAX_ARCHIVE_BYTES,
							requestedBytes: UPLOAD_MAX_ARCHIVE_BYTES,
							limitBytes: 2 * UPLOAD_MAX_ARCHIVE_BYTES,
						},
					}),
				);
			}),
		testTimeout,
	);
});

layer(makeUploadIntentsLayer())((test) => {
	test.effect(
		"caps how many intents one user keeps open",
		() =>
			Effect.gen(function* () {
				const service = yield* UploadIntentsService;
				yield* Effect.forEach(Array.from({ length: 20 }), () =>
					service.createUploadIntent(user, { ...png, size: 0, kind: "temporary" }),
				);
				assertExitFails(
					yield* Effect.exit(
						service.createUploadIntent(user, { ...png, size: 0, kind: "permanent" }),
					),
					new UploadBadRequest({ reason: { code: "too-many-open-uploads" } }),
				);
			}),
		testTimeout,
	);
});

layer(makeUploadIntentsLayer({ lifecycleActive: true }))((test) => {
	test.effect(
		"rejects new intents while the account lifecycle runs",
		() =>
			Effect.gen(function* () {
				const service = yield* UploadIntentsService;
				assertExitFails(
					yield* Effect.exit(service.createUploadIntent(user, { ...png, kind: "temporary" })),
					new UploadBadRequest({ reason: { code: "lifecycle-active" } }),
				);
			}),
		testTimeout,
	);
});

for (const provider of ["local", "s3"] as const) {
	layer(makeUploadIntentsLayer({ provider }))((test) => {
		test.effect(
			`completes a permanent ${provider} upload into a hashed managed asset and releases its intent`,
			() =>
				Effect.gen(function* () {
					const service = yield* UploadIntentsService;
					const fake = yield* FakeUploadStore;
					const intent = yield* service.createUploadIntent(user, { ...png, kind: "permanent" });
					const completion = yield* transfer(intent);
					assert("key" in completion);
					expect(completion.type).toBe(provider);
					expect(yield* fake.writes).toEqual([{ bytes: [1, 2, 3], key: completion.key }]);
					expect(yield* fake.registrations).toEqual([
						{ key: completion.key, sha256: sha256Hex(bytes) },
					]);
					expect(yield* storedIntent(intent.intentId)).toBeNull();
					assertExitFails(
						yield* Effect.exit(transfer(intent)),
						new UploadBadRequest({ reason: { code: "intent-expired", intentId: intent.intentId } }),
					);
				}),
			testTimeout,
		);
	});
}

layer(makeUploadIntentsLayer())((test) => {
	test.effect(
		"rejects transfers outside the intent's ticket, content type, and declared size",
		() =>
			Effect.gen(function* () {
				const service = yield* UploadIntentsService;
				const fake = yield* FakeUploadStore;
				const intent = yield* service.createUploadIntent(user, { ...png, kind: "temporary" });
				const other = yield* service.createUploadIntent(user, { ...png, kind: "temporary" });
				assertExitFails(
					yield* Effect.exit(
						service.transferUploadIntent(
							intent.intentId,
							ticketOf(other.uploadUrl),
							"image/png",
							"3",
							Stream.make(bytes),
						),
					),
					new UploadBadRequest({ reason: { code: "invalid-upload-target" } }),
				);
				assertExitFails(
					yield* Effect.exit(transfer(intent, { contentType: "image/jpeg" })),
					new UploadBadRequest({
						reason: { actual: "image/jpeg", expected: "image/png", code: "content-type-mismatch" },
					}),
				);
				assertExitFails(
					yield* Effect.exit(transfer(intent, { contentLength: "4" })),
					new UploadBadRequest({
						reason: { actualBytes: 4, expectedBytes: 3, code: "upload-size-mismatch" },
					}),
				);
				expect(yield* fake.writes).toEqual([]);
				expect(yield* storedIntent(intent.intentId)).toMatchObject({ state: "pending" });
				expect(yield* transfer(intent)).toMatchObject({ expiresAt: "1970-01-01T00:15:00.000Z" });
			}),
		testTimeout,
	);
});

layer(makeUploadIntentsLayer({ provider: "s3" }))((test) => {
	test.effect(
		"keeps temporary uploads local, with the latest derivative stored before their claim, and holds a claimed upload for its processing lease",
		() =>
			Effect.gen(function* () {
				const service = yield* UploadIntentsService;
				const fake = yield* FakeUploadStore;
				const intent = yield* service.createUploadIntent(user, { ...png, kind: "temporary" });
				const completion = yield* transfer(intent);
				assert("token" in completion);
				const [written] = yield* fake.writes;
				assert(written);
				const locator = { type: "local", key: written.key } as const;
				const derivativeLocator = {
					type: "local",
					key: written.key.replace(/\.png$/, "-derivative.png"),
				} as const;
				expect(yield* service.readTemporaryUpload(completion.token, user.id)).toEqual({
					locator,
					derivative: null,
					fileName: "photo.png",
				});
				assertExitFails(
					yield* Effect.exit(
						service.readTemporaryUpload(completion.token, UserId.make("other-user")),
					),
					new UploadBadRequest({ reason: { code: "token-forbidden" } }),
				);
				yield* service.storeTemporaryDerivative(completion.token, user.id, "first", bytes);
				yield* service.storeTemporaryDerivative(
					completion.token,
					user.id,
					"second",
					new Uint8Array([4]),
				);
				const derivative = { key: "second", locator: derivativeLocator };
				expect((yield* service.readTemporaryUpload(completion.token, user.id)).derivative).toEqual(
					derivative,
				);
				yield* TestClock.adjust("100 seconds");
				const claimed = yield* service.claimTemporaryUpload(completion.token, user.id, "first");
				expect(claimed).toEqual({
					locator,
					derivative,
					fileName: "photo.png",
					intentId: intent.intentId,
					leaseExpiresAt: "1970-01-02T00:01:40.000Z",
					resolvedPath: `/isolated-test/${written.key}`,
				});
				yield* service.storeTemporaryDerivative(completion.token, user.id, "late", bytes);
				expect((yield* fake.writes).slice(1)).toEqual([
					{ bytes: [1, 2, 3], key: derivativeLocator.key },
					{ bytes: [4], key: derivativeLocator.key },
				]);
				yield* TestClock.adjust("1000 seconds");
				expect(yield* service.claimTemporaryUpload(completion.token, user.id, "first")).toEqual(
					claimed,
				);
				assertExitFails(
					yield* Effect.exit(service.claimTemporaryUpload(completion.token, user.id, "second")),
					new UploadBadRequest({ reason: { code: "token-already-claimed" } }),
				);
				yield* service.cleanupPendingIntents(100);
				expect(yield* fake.deletedObjects).toEqual([]);
				yield* TestClock.adjust("85400 seconds");
				assertExitFails(
					yield* Effect.exit(service.claimTemporaryUpload(completion.token, user.id, "first")),
					new UploadBadRequest({ reason: { code: "token-invalid" } }),
				);
				yield* service.cleanupPendingIntents(100);
				expect(yield* storedIntent(intent.intentId)).toBeNull();
				expect(yield* fake.deletedObjects).toEqual([locator, derivativeLocator]);
			}),
		testTimeout,
	);
});

layer(makeUploadIntentsLayer())((test) => {
	test.effect(
		"expires an unclaimed temporary upload token",
		() =>
			Effect.gen(function* () {
				const service = yield* UploadIntentsService;
				const completion = yield* service.uploadBytes(
					user,
					{ kind: "temporary", fileName: "photo.png", contentType: "image/png" },
					bytes,
				);
				assert("token" in completion);
				yield* TestClock.adjust("900 seconds");
				assertExitFails(
					yield* Effect.exit(service.claimTemporaryUpload(completion.token, user.id, "claim")),
					new UploadBadRequest({ reason: { code: "token-invalid" } }),
				);
			}),
		testTimeout,
	);
});

layer(makeUploadIntentsLayer({ objectDeletionFails: true }))((test) => {
	test.effect(
		"leaves an expired intent due when deleting its object fails",
		() =>
			Effect.gen(function* () {
				const service = yield* UploadIntentsService;
				const fake = yield* FakeUploadStore;
				const intent = yield* service.createUploadIntent(user, { ...png, kind: "permanent" });
				yield* TestClock.adjust("900 seconds");
				assertExitFails(
					yield* Effect.exit(transfer(intent)),
					new UploadBadRequest({ reason: { code: "invalid-upload-target" } }),
				);
				yield* service.cleanupPendingIntents(100);
				expect((yield* fake.deletedObjects).length).toBe(1);
				expect(yield* storedIntent(intent.intentId)).toMatchObject({ state: "pending" });
			}),
		testTimeout,
	);
});

layer(makeUploadIntentsLayer({ blockWrite: true }))((test) => {
	test.effect(
		"deletes the written object when its intent disappears during the transfer",
		() =>
			Effect.gen(function* () {
				const service = yield* UploadIntentsService;
				const fake = yield* FakeUploadStore;
				const intent = yield* service.createUploadIntent(user, { ...png, kind: "temporary" });
				const transferring = yield* Effect.forkScoped(Effect.exit(transfer(intent)));
				yield* fake.awaitWrite;
				yield* Effect.flatMap(UploadIntentsRepository, (repository) =>
					repository.remove(intent.intentId),
				);
				yield* fake.releaseWrite;
				assertExitFails(
					yield* Fiber.join(transferring),
					new UploadBadRequest({ reason: { code: "intent-expired", intentId: intent.intentId } }),
				);
				const [written] = yield* fake.writes;
				assert(written);
				expect(yield* fake.deletedObjects).toEqual([{ type: "local", key: written.key }]);
			}),
		testTimeout,
	);
});

layer(makeUploadIntentsLayer({ blockWrite: true }))((test) => {
	test.effect(
		"a transfer excludes other transfers and deletion; concurrent claimants have one winner",
		() =>
			Effect.gen(function* () {
				const service = yield* UploadIntentsService;
				const fake = yield* FakeUploadStore;
				const intent = yield* service.createUploadIntent(user, { ...png, kind: "temporary" });
				const transferring = yield* Effect.forkScoped(transfer(intent));
				yield* fake.awaitWrite;
				assertExitFails(
					yield* Effect.exit(transfer(intent)),
					new UploadBadRequest({ reason: { code: "intent-busy", intentId: intent.intentId } }),
				);
				assertExitFails(
					yield* Effect.exit(service.deleteTemporaryUpload(intent.intentId)),
					new UploadBadRequest({ reason: { code: "intent-busy", intentId: intent.intentId } }),
				);
				yield* fake.releaseWrite;
				const completion = yield* Fiber.join(transferring);
				assert("token" in completion);
				const claims = yield* Effect.all(
					[
						service.claimTemporaryUpload(completion.token, user.id, "claim-a").pipe(Effect.result),
						service.claimTemporaryUpload(completion.token, user.id, "claim-b").pipe(Effect.result),
					],
					{ concurrency: "unbounded" },
				);
				expect(claims.filter((result) => result._tag === "Success")).toHaveLength(1);
				const rejectedClaim = claims.find((result) => result._tag === "Failure");
				assert(rejectedClaim);
				expect(["token-busy", "token-already-claimed"]).toContain(
					rejectedClaim.failure.reason.code,
				);
			}),
		testTimeout,
	);
});
