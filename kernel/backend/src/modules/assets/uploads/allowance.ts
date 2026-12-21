import { UploadBadRequest } from "@ryot-io/contract/modules/assets/schemas";
import { UPLOAD_MAX_ARCHIVE_BYTES } from "@ryot-io/contract/modules/assets/upload-policy";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { Context, Effect, Layer, Option } from "effect";

import { LifecycleWriteGuard } from "#modules/accounts/auth/lifecycle-write-guard";
import { AppConfig } from "#platform/config/service";
import { DatabaseSession } from "#platform/db/session";

import { ManagedAssetsRepository } from "../storage/managed-assets-repository";
import { makeUploadIntentsRepository } from "./intents-repository";

const TEMPORARY_LIMIT_BYTES = 2 * UPLOAD_MAX_ARCHIVE_BYTES;
const MAX_OPEN_INTENTS_PER_USER = 20;

export class StorageAllowance extends Context.Service<StorageAllowance>()(
	"@ryot-io/kernel-backend/modules/assets/uploads/allowance/StorageAllowance",
	{
		make: Effect.gen(function* () {
			const config = yield* AppConfig;
			const session = yield* DatabaseSession;
			const lifecycle = yield* LifecycleWriteGuard;
			const intents = yield* makeUploadIntentsRepository;
			const managedAssets = yield* ManagedAssetsRepository;

			const admit = Effect.fn("StorageAllowance.admit")(function* (
				userId: UserId,
				kind: "permanent" | "temporary",
				requestedBytes: number,
			) {
				yield* session.requireTransaction;
				yield* session.acquireUserWriteLock(userId);
				if (yield* lifecycle.isActive(userId)) {
					return yield* new UploadBadRequest({ reason: { code: "lifecycle-active" } });
				}
				const reservations = yield* intents.reservationsForUser(userId);
				if (reservations.count >= MAX_OPEN_INTENTS_PER_USER) {
					return yield* new UploadBadRequest({ reason: { code: "too-many-open-uploads" } });
				}
				const limitBytes =
					kind === "temporary"
						? Option.some(TEMPORARY_LIMIT_BYTES)
						: config.fileStorage.userQuotaBytes;
				if (Option.isNone(limitBytes)) {
					return yield* Effect.void;
				}
				const usedBytes =
					kind === "temporary"
						? reservations.bytes(kind)
						: reservations.bytes(kind) + (yield* managedAssets.activeBytesForOwner(userId));
				if (usedBytes + requestedBytes > limitBytes.value) {
					return yield* new UploadBadRequest({
						reason: {
							kind,
							usedBytes,
							requestedBytes,
							limitBytes: limitBytes.value,
							code: "storage-quota-exceeded",
						},
					});
				}
				return yield* Effect.void;
			});

			return { admit };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
