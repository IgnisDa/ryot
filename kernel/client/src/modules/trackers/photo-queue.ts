import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Deferred, Effect } from "effect";
import { Base64 } from "effect/encoding";

import { AuthenticatedApi, bindAuthenticatedGroup } from "#/api/authenticated";
import { type ApiScope, apiScopeKey } from "#/api/scope";
import {
	defineKernelMutation,
	type KernelHostServices,
	type KernelOperationContext,
} from "#/host-services";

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
	const runApplications = bindAuthenticatedGroup(yield* AuthenticatedApi, "applications");
	const sent = yield* runApplications(scope, (group) =>
		group.uploadPhoto({
			payload: {
				id,
				mime: photo.mime,
				original: Base64.encode(new Uint8Array(photo.original)),
				thumbnail: Base64.encode(new Uint8Array(photo.thumbnail)),
			},
		}),
	).pipe(Effect.result);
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
	effect: Effect.Effect<A, E, AuthenticatedApi>,
) =>
	effect.pipe(
		Effect.provideService(AuthenticatedApi, hostServices.runtime.runSync(AuthenticatedApi)),
		Effect.provideService(PhotoQueue, hostServices.runtime.runSync(PhotoQueue)),
	);

export const queuePhotoMutation = defineKernelMutation(
	({ input, hostServices }: KernelOperationContext<Parameters<typeof queuePhoto>[1]>) =>
		withHost(
			hostServices,
			queuePhoto(hostServices.scope, input).pipe(
				Effect.provideService(PhotoImages, hostServices.runtime.runSync(PhotoImages)),
			),
		),
);

export const uploadQueuedPhotoMutation = defineKernelMutation(
	({ input, hostServices }: KernelOperationContext<string>) =>
		withHost(hostServices, uploadQueuedPhoto(hostServices.scope, input)),
);

export const queuedPhotoStatesMutation = defineKernelMutation(
	({ input, hostServices }: KernelOperationContext<readonly string[]>) =>
		withHost(hostServices, queuedPhotoStates(hostServices.scope, input)),
);

export const discardQueuedPhotoMutation = defineKernelMutation(
	({ input, hostServices }: KernelOperationContext<string>) =>
		withHost(hostServices, discardQueuedPhoto(hostServices.scope, input)),
);

export const discardEntryPhotosMutation = defineKernelMutation(
	({ input, hostServices }: KernelOperationContext<{ readonly entryId: string }>) =>
		withHost(hostServices, discardEntryPhotos(hostServices.scope, input.entryId)),
);

export const flushQueuedPhotosMutation = defineKernelMutation(
	({ input, hostServices }: KernelOperationContext<readonly string[]>) =>
		withHost(
			hostServices,
			flushQueuedPhotos(hostServices.scope).pipe(
				Effect.andThen(queuedPhotoStates(hostServices.scope, input)),
				Effect.map((found) => [...found.keys()]),
				Effect.orElseSucceed(() => input),
			),
		),
);
