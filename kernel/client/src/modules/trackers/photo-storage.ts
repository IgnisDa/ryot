import { PhotoUpload } from "@ryot-io/contract/modules/applications/trackers";
import { Context, Effect, Option, Schema } from "effect";

import { type ApiScope, apiScopeKey } from "#/api/scope";

const DATABASE_NAME = "ryot-photo-queue";
const STORE_NAME = "photos";
const ACCOUNT_INDEX = "account";

const Bytes = Schema.declare(
	(input: unknown): input is ArrayBuffer => input instanceof ArrayBuffer,
);
const QueuedPhoto = Schema.Struct({
	original: Bytes,
	thumbnail: Bytes,
	id: Schema.String,
	failed: Schema.Boolean,
	account: Schema.String,
	mime: PhotoUpload.fields.mime,
	entryId: Schema.NullOr(Schema.String),
});
type QueuedPhoto = typeof QueuedPhoto.Type;
const decodeQueuedPhoto = Schema.decodeUnknownOption(QueuedPhoto);

type PhotoQueueStore = {
	readonly put: (photo: QueuedPhoto) => Effect.Effect<void, PhotoQueueError>;
	readonly list: (account: string) => Effect.Effect<readonly QueuedPhoto[], PhotoQueueError>;
	readonly remove: (
		account: string,
		ids: readonly string[],
	) => Effect.Effect<void, PhotoQueueError>;
	/** Records an upload outcome only while the photo is still queued, so a discard is never undone. */
	readonly mark: (
		account: string,
		id: string,
		failed: boolean,
	) => Effect.Effect<void, PhotoQueueError>;
};

class PhotoQueueError extends Schema.TaggedError<
	PhotoQueueError,
	{ readonly brand: unique symbol }
>()("PhotoQueueError", { cause: Schema.Unknown }) {}

const validPhotos = (records: readonly unknown[]) =>
	records.flatMap((record) => Option.toArray(decodeQueuedPhoto(record)));

const memoryKey = (account: string, id: string) => `${account}:${id}`;

export const memoryPhotoStore = (): PhotoQueueStore => {
	const photos = new Map<string, QueuedPhoto>();
	return {
		put: (photo) => Effect.sync(() => void photos.set(memoryKey(photo.account, photo.id), photo)),
		list: (account) =>
			Effect.sync(() => [...photos.values()].filter((photo) => photo.account === account)),
		remove: (account, ids) =>
			Effect.sync(() => ids.forEach((id) => photos.delete(memoryKey(account, id)))),
		mark: (account, id, failed) =>
			Effect.sync(() => {
				const photo = photos.get(memoryKey(account, id));
				if (photo !== undefined) {
					photos.set(memoryKey(account, id), { ...photo, failed });
				}
			}),
	};
};

const indexedDbStore = (factory: IDBFactory): PhotoQueueStore => {
	let database: undefined | IDBDatabase;
	const open = Effect.suspend(() =>
		database === undefined
			? Effect.callback<IDBDatabase, PhotoQueueError>((resume) => {
					try {
						const request = factory.open(DATABASE_NAME, 1);
						request.addEventListener("upgradeneeded", () =>
							request.result
								.createObjectStore(STORE_NAME, { keyPath: ["account", "id"] })
								.createIndex(ACCOUNT_INDEX, "account"),
						);
						request.addEventListener("success", () => {
							database = request.result;
							database.addEventListener("close", () => {
								database = undefined;
							});
							resume(Effect.succeed(request.result));
						});
						request.addEventListener("error", () =>
							resume(Effect.fail(new PhotoQueueError({ cause: request.error }))),
						);
					} catch (cause) {
						resume(Effect.fail(new PhotoQueueError({ cause })));
					}
				})
			: Effect.succeed(database),
	);
	const transact = <A>(
		mode: IDBTransactionMode,
		operate: (store: IDBObjectStore) => () => A,
	): Effect.Effect<A, PhotoQueueError> =>
		Effect.flatMap(open, (opened) =>
			Effect.callback<A, PhotoQueueError>((resume) => {
				try {
					const transaction = opened.transaction(STORE_NAME, mode);
					const result = operate(transaction.objectStore(STORE_NAME));
					transaction.addEventListener("complete", () => resume(Effect.succeed(result())));
					transaction.addEventListener("abort", () =>
						resume(Effect.fail(new PhotoQueueError({ cause: transaction.error }))),
					);
				} catch (cause) {
					database = undefined;
					resume(Effect.fail(new PhotoQueueError({ cause })));
				}
			}),
		);
	return {
		put: (photo) =>
			transact("readwrite", (store) => {
				store.put(photo);
				return () => undefined;
			}),
		remove: (account, ids) =>
			transact("readwrite", (store) => {
				ids.forEach((id) => store.delete([account, id]));
				return () => undefined;
			}),
		list: (account) =>
			transact("readonly", (store) => {
				const request = store.index(ACCOUNT_INDEX).getAll(account);
				return () => validPhotos(request.result);
			}),
		mark: (account, id, failed) =>
			transact("readwrite", (store) => {
				const request = store.get([account, id]);
				request.addEventListener("success", () => {
					const photo = decodeQueuedPhoto(request.result);
					if (Option.isSome(photo)) {
						store.put({ ...photo.value, failed });
					}
				});
				return () => undefined;
			}),
	};
};

export type PhotoQueueService = { readonly online: () => boolean; readonly store: PhotoQueueStore };

export const makePhotoQueue = (
	store: PhotoQueueStore,
	online: () => boolean,
): PhotoQueueService => ({ store, online });

const deviceIndexedDb = () => {
	try {
		return globalThis.indexedDB;
	} catch {
		return undefined;
	}
};

export const PhotoQueue = Context.Reference<PhotoQueueService>(
	"@ryot-io/kernel-client/modules/trackers/photo-queue/PhotoQueue",
	{
		defaultValue: () => {
			const factory = deviceIndexedDb();
			return makePhotoQueue(
				factory === undefined ? memoryPhotoStore() : indexedDbStore(factory),
				() => globalThis.navigator.onLine,
			);
		},
	},
);

const discardQueuedPhotos = (scope: ApiScope, keep: (photo: QueuedPhoto) => boolean) =>
	Effect.gen(function* () {
		const queue = yield* PhotoQueue;
		const account = apiScopeKey(scope);
		const photos = yield* queue.store.list(account);
		const dropped = photos.filter((photo) => !keep(photo)).map((photo) => photo.id);
		if (dropped.length > 0) {
			yield* queue.store.remove(account, dropped);
		}
	}).pipe(Effect.ignore);

export const discardQueuedPhoto = (scope: ApiScope, id: string) =>
	discardQueuedPhotos(scope, (photo) => photo.id !== id);

/** Drops the photos an entry draft queued, once that draft is abandoned. */
export const discardEntryPhotos = (scope: ApiScope, entryId: string) =>
	discardQueuedPhotos(scope, (photo) => photo.entryId !== entryId);

/** Removes every photo this device queued for an account; for sign-out. */
export const clearQueuedPhotos = (scope: ApiScope) => discardQueuedPhotos(scope, () => false);
