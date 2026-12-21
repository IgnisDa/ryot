import { expect } from "bun:test";

import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { ServerOrigin } from "#/api/origin";
import { makeAuthenticatedApiStub } from "#/api/ports.test-layer";
import { apiScopeKey } from "#/api/scope";

import { flushQueuedPhotos, queuePhoto } from "./photo-queue";
import { PhotoImages } from "./photo-service";
import {
	clearQueuedPhotos,
	discardEntryPhotos,
	makePhotoQueue,
	memoryPhotoStore,
	PhotoQueue,
} from "./photo-storage";

const serverUrl = ServerOrigin.make("https://example.test");
const mine = { serverUrl, userId: "user-1" };
const theirs = { serverUrl, userId: "user-2" };

const add = (scope: typeof mine, id: string, entryId: string) =>
	queuePhoto(scope, { id, entryId, mime: "image/png", file: new Blob(["abc"]) });

const setup = (duringUpload: () => Effect.Effect<void> = () => Effect.void) => {
	const uploads: string[] = [];
	const store = memoryPhotoStore();
	const failing = new Set<string>();
	const layer = Layer.mergeAll(
		makeAuthenticatedApiStub({
			applications: {
				uploadPhoto: (_scope, request) =>
					Effect.gen(function* () {
						uploads.push(request.payload.id);
						yield* duringUpload();
						if (failing.has(request.payload.id)) {
							return yield* new AuthenticatedApiError({ cause: "Rejected" });
						}
						return { id: request.payload.id };
					}),
			},
		}),
		Layer.succeed(PhotoImages, {
			copy: () => Effect.die("unused"),
			thumbnail: () => Effect.succeed(new Blob(["thumb"], { type: "image/jpeg" })),
		}),
		Layer.succeed(
			PhotoQueue,
			makePhotoQueue(store, () => true),
		),
	);
	const queued = (scope: typeof mine) =>
		Effect.map(store.list(apiScopeKey(scope)), (photos) => photos.map((photo) => photo.id).sort());
	return {
		store,
		queued,
		failing,
		uploads,
		services: Effect.runSync(Effect.scoped(Layer.build(layer))),
	};
};

it.effect("uploads waiting photos and leaves failed ones for the person", () => {
	const { store, queued, uploads, services } = setup();
	return Effect.gen(function* () {
		yield* add(mine, "fresh", "entry-1");
		yield* add(mine, "failed", "entry-1");
		const failed = (yield* store.list(apiScopeKey(mine))).find((photo) => photo.id === "failed");
		if (failed !== undefined) {
			yield* store.put({ ...failed, failed: true });
		}

		yield* flushQueuedPhotos(mine);

		expect(uploads).toEqual(["fresh"]);
		expect(yield* queued(mine)).toEqual(["failed"]);
	}).pipe(Effect.provide(services));
});

it.effect("discards one entry's photos and clears one account without touching others", () => {
	const { queued, services } = setup();
	return Effect.gen(function* () {
		yield* add(mine, "a", "entry-1");
		yield* add(mine, "b", "entry-2");
		yield* add(theirs, "c", "entry-1");

		yield* discardEntryPhotos(mine, "entry-1");
		expect(yield* queued(mine)).toEqual(["b"]);
		expect(yield* queued(theirs)).toEqual(["c"]);

		yield* clearQueuedPhotos(mine);
		expect(yield* queued(mine)).toEqual([]);
		expect(yield* queued(theirs)).toEqual(["c"]);
	}).pipe(Effect.provide(services));
});

it.effect("does not bring back a photo discarded while its upload was failing", () => {
	const { queued, failing, services } = setup(() => discardEntryPhotos(mine, "entry-1"));
	return Effect.gen(function* () {
		yield* add(mine, "a", "entry-1");
		failing.add("a");

		yield* flushQueuedPhotos(mine);

		expect(yield* queued(mine)).toEqual([]);
	}).pipe(Effect.provide(services));
});
