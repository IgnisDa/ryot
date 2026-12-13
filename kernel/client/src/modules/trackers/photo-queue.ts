import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createRyotHostMutation } from "@ryot-io/plugin-client-sdk/react";
import { Deferred, Effect } from "effect";
import { Base64 } from "effect/encoding";

import { ApplicationsApi } from "#/api/applications";
import { type ApiScope, apiScopeKey } from "#/api/scope";
import { KernelHostServices } from "#/host-services";

import { PhotoError, PhotoImages, type PhotoMime } from "./photo-service";
import {
	discardEntryPhotos,
	discardQueuedPhoto,
	PhotoQueue,
	type PhotoQueueService,
} from "./photo-storage";

export type PhotoUploadOutcome = "offline" | "uploaded";

const inflight = new Map<string, Deferred.Deferred<PhotoUploadOutcome, PhotoError>>();

const uploadFailed = () =>
	new PhotoError({ reason: kernelMessage("client.records.photos.upload-failed", { count: 1 }) });

const bytes = (blob: Blob) =>
	Effect.tryPromise({ catch: uploadFailed, try: () => blob.arrayBuffer() });

const findPhoto = (queue: PhotoQueueService, account: string, id: string) =>
	Effect.map(queue.store.list(account), (photos) => photos.find((photo) => photo.id === id));

export const queuePhoto = Effect.fn("PhotoQueue.queuePhoto")(function* (
	scope: ApiScope,
	photo: {
		readonly id: string;
		readonly file: Blob;
		readonly mime: PhotoMime;
		readonly entryId: null | string;
	},
) {
	const queue = yield* PhotoQueue;
	const account = apiScopeKey(scope);
	if (
		(yield* findPhoto(queue, account, photo.id).pipe(Effect.mapError(uploadFailed))) !== undefined
	) {
		return;
	}
	const images = yield* PhotoImages;
	const thumbnail = yield* images.thumbnail(photo.file).pipe(Effect.mapError(uploadFailed));
	const [original, preview] = yield* Effect.all([bytes(photo.file), bytes(thumbnail)]);
	yield* queue.store
		.put({
			account,
			original,
			id: photo.id,
			failed: false,
			mime: photo.mime,
			thumbnail: preview,
			entryId: photo.entryId,
		})
		.pipe(Effect.mapError(uploadFailed));
});

const sendPhoto = Effect.fnUntraced(function* (scope: ApiScope, id: string) {
	const queue = yield* PhotoQueue;
	const account = apiScopeKey(scope);
	const photo = yield* findPhoto(queue, account, id).pipe(Effect.mapError(uploadFailed));
	if (photo === undefined) {
		return "uploaded" as const;
	}
	const keep = (failed: boolean) =>
		queue.store.mark(account, id, failed).pipe(Effect.mapError(uploadFailed));
	if (!queue.online()) {
		yield* keep(false);
		return "offline" as const;
	}
	const api = yield* ApplicationsApi;
	const sent = yield* api
		.uploadPhoto(scope, {
			payload: {
				id,
				mime: photo.mime,
				original: Base64.encode(new Uint8Array(photo.original)),
				thumbnail: Base64.encode(new Uint8Array(photo.thumbnail)),
			},
		})
		.pipe(Effect.result);
	if (sent._tag === "Success") {
		yield* queue.store.remove(account, [id]).pipe(Effect.ignore);
		return "uploaded" as const;
	}
	if (!queue.online()) {
		yield* keep(false);
		return "offline" as const;
	}
	yield* keep(true);
	return yield* uploadFailed();
});

/** Uploads a queued photo once per device at a time; resent bytes are identical, so the server keeps one copy. */
const uploadQueuedPhoto = (scope: ApiScope, id: string) =>
	Effect.gen(function* () {
		const key = `${apiScopeKey(scope)}:${id}`;
		const running = inflight.get(key);
		if (running !== undefined) {
			return yield* Deferred.await(running);
		}
		const done = Deferred.makeUnsafe<PhotoUploadOutcome, PhotoError>();
		inflight.set(key, done);
		yield* sendPhoto(scope, id).pipe(
			Effect.onExit((exit) =>
				Effect.sync(() => inflight.delete(key)).pipe(Effect.andThen(Deferred.done(done, exit))),
			),
			Effect.forkDetach,
		);
		return yield* Deferred.await(done);
	});

const queuedPhotoStates = Effect.fn("PhotoQueue.queuedPhotoStates")(function* (
	scope: ApiScope,
	ids: readonly string[],
) {
	const queue = yield* PhotoQueue;
	const photos = yield* queue.store.list(apiScopeKey(scope)).pipe(Effect.mapError(uploadFailed));
	return new Map(
		photos.filter((photo) => ids.includes(photo.id)).map((photo) => [photo.id, photo.failed]),
	);
});

/** Uploads an account's waiting photos, leaving failed ones for the person to retry or remove. */
export const flushQueuedPhotos = (scope: ApiScope) =>
	Effect.gen(function* () {
		const queue = yield* PhotoQueue;
		const photos = yield* queue.store.list(apiScopeKey(scope));
		yield* Effect.forEach(
			photos.filter((photo) => !photo.failed),
			(photo) => uploadQueuedPhoto(scope, photo.id).pipe(Effect.ignore),
			{ discard: true },
		);
	}).pipe(Effect.ignore);

const withHost = <A, E>(
	hostServices: KernelHostServices,
	effect: Effect.Effect<A, E, ApplicationsApi>,
) =>
	effect.pipe(
		Effect.provideService(ApplicationsApi, hostServices.runtime.runSync(ApplicationsApi)),
		Effect.provideService(PhotoQueue, hostServices.runtime.runSync(PhotoQueue)),
	);

export const queuePhotoMutation = createRyotHostMutation<
	Parameters<typeof queuePhoto>[1],
	void,
	KernelHostServices,
	PhotoError
>(
	({ input, hostServices }) =>
		withHost(
			hostServices,
			queuePhoto(hostServices.scope, input).pipe(
				Effect.provideService(PhotoImages, hostServices.runtime.runSync(PhotoImages)),
			),
		),
	{ hostServices: KernelHostServices },
);

export const uploadQueuedPhotoMutation = createRyotHostMutation<
	string,
	PhotoUploadOutcome,
	KernelHostServices,
	PhotoError
>(
	({ input, hostServices }) => withHost(hostServices, uploadQueuedPhoto(hostServices.scope, input)),
	{ hostServices: KernelHostServices },
);

export const queuedPhotoStatesMutation = createRyotHostMutation<
	readonly string[],
	ReadonlyMap<string, boolean>,
	KernelHostServices,
	PhotoError
>(
	({ input, hostServices }) => withHost(hostServices, queuedPhotoStates(hostServices.scope, input)),
	{ hostServices: KernelHostServices },
);

export const discardQueuedPhotoMutation = createRyotHostMutation<
	string,
	void,
	KernelHostServices,
	never
>(
	({ input, hostServices }) =>
		withHost(hostServices, discardQueuedPhoto(hostServices.scope, input)),
	{ hostServices: KernelHostServices },
);

export const discardEntryPhotosMutation = createRyotHostMutation<
	{ readonly entryId: string },
	void,
	KernelHostServices,
	never
>(
	({ input, hostServices }) =>
		withHost(hostServices, discardEntryPhotos(hostServices.scope, input.entryId)),
	{ hostServices: KernelHostServices },
);

/** Uploads the account's waiting photos and returns which of the given ids are still queued on this device. */
export const flushQueuedPhotosMutation = createRyotHostMutation<
	readonly string[],
	readonly string[],
	KernelHostServices,
	never
>(
	({ input, hostServices }) =>
		withHost(
			hostServices,
			flushQueuedPhotos(hostServices.scope).pipe(
				Effect.andThen(queuedPhotoStates(hostServices.scope, input)),
				Effect.map((found) => [...found.keys()]),
				Effect.orElseSucceed(() => input),
			),
		),
	{ hostServices: KernelHostServices },
);
