import { expect } from "bun:test";

import type { TrackerPhotos } from "@ryot-io/contract/modules/applications/trackers";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";
import { useState } from "react";

import { AuthenticatedApiError } from "#/api/authenticated";
import { ServerOrigin } from "#/api/origin";
import { makeApplicationsApi } from "#/api/ports.test-layer";
import { apiScopeKey } from "#/api/scope";
import { mountHostedTestScreen } from "#/host-screen.test-support";

import { PhotoDraftScope, PhotoInput } from "./photo-input";
import { PhotoImages } from "./photo-service";
import { makePhotoQueue, memoryPhotoStore, PhotoQueue } from "./photo-storage";

type Upload = { readonly id: string; readonly mime: string; readonly original: string };

const testScope = { userId: "user-1", serverUrl: ServerOrigin.make("https://example.test") };

const failure = () => new AuthenticatedApiError({ cause: "Connection lost" });

const mountInput = (
	options: {
		readonly online?: boolean;
		readonly disabled?: boolean;
		readonly failUploads?: number;
		readonly value?: TrackerPhotos;
	} = {},
) => {
	const uploads: Upload[] = [];
	const thumbnails: string[] = [];
	const reads: string[] = [];
	const changes: (undefined | TrackerPhotos)[] = [];
	const unsettled: boolean[] = [];
	const network = { online: options.online ?? true };
	const store = memoryPhotoStore();
	function Harness() {
		const [value, setValue] = useState(options.value);
		const [shown, setShown] = useState(true);
		return (
			<>
				<button type="button" onClick={() => setShown(!shown)}>
					Toggle
				</button>
				{shown ? (
					<PhotoDraftScope entryId="entry-1">
						<PhotoInput
							value={value}
							disabled={options.disabled ?? false}
							onUnsettledChange={(next) => unsettled.push(next)}
							onChange={(next) => {
								changes.push(next);
								setValue(next);
							}}
						/>
					</PhotoDraftScope>
				) : null}
			</>
		);
	}
	const view = mountHostedTestScreen(<Harness />, {
		query: () => Effect.succeed({ data: {} }),
		layer: Layer.mergeAll(
			makeApplicationsApi({
				photo: (_scope, request) =>
					Effect.sync(() => {
						reads.push(`${request.query.id}:${request.query.size}`);
						return { data: "dGh1bWI=", mime: "image/jpeg" as const };
					}),
				uploadPhoto: (_scope, request) =>
					Effect.suspend(() => {
						const { thumbnail, ...upload } = request.payload;
						uploads.push(upload);
						thumbnails.push(thumbnail);
						return uploads.length <= (options.failUploads ?? 0)
							? Effect.fail(failure())
							: Effect.succeed({ id: upload.id });
					}),
			}),
			Layer.succeed(PhotoImages, {
				copy: () => Effect.die("unused"),
				thumbnail: () => Effect.succeed(new Blob(["thumb"], { type: "image/jpeg" })),
			}),
			Layer.succeed(
				PhotoQueue,
				makePhotoQueue(store, () => network.online),
			),
		),
	});
	return { ...view, reads, store, network, uploads, changes, unsettled, thumbnails };
};

const pick = (file: File) =>
	Effect.gen(function* () {
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: "Add photo" })),
		);
		const input = document.body.querySelector<HTMLInputElement>("input[type=file]");
		expect(input?.accept).toBe("image/jpeg,image/png,image/webp");
		Object.defineProperty(input, "files", { value: { length: 1, item: () => file } });
		fireEvent.change(input ?? document.body);
	});

const png = () => new File(["abc"], "beach.png", { type: "image/png" });

const stored = (view: ReturnType<typeof mountInput>) =>
	Effect.runPromise(view.store.list(apiScopeKey(testScope)));

const toggle = () => fireEvent.click(screen.getByRole("button", { name: "Toggle" }));

it.live("queues a photo under its final id, then uploads the original and a canvas thumbnail", () =>
	Effect.gen(function* () {
		const view = mountInput();
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* pick(png());
		yield* Effect.promise(() => screen.findByRole("img", { name: "Photo 1 of 1" }));

		const id = view.uploads[0]?.id ?? "";
		expect(id).toMatch(/^[0-9a-f-]{36}$/);
		expect(view.uploads).toEqual([{ id, original: "YWJj", mime: "image/png" }]);
		expect(view.thumbnails).toEqual(["dGh1bWI="]);
		expect(view.changes).toEqual([{ ids: [id], kind: "photos" }]);
		expect(view.reads).toEqual([`${id}:thumbnail`]);
		expect(yield* Effect.promise(() => stored(view))).toEqual([]);
	}),
);

it.live("explains unsupported and oversized files without uploading them", () =>
	Effect.gen(function* () {
		const view = mountInput();
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* pick(new File(["gif"], "loop.gif", { type: "image/gif" }));
		expect(screen.getByRole("alert").textContent).toBe("Choose a JPEG, PNG, or WebP image.");

		yield* pick(
			new File([new Uint8Array(5 * 1024 * 1024 + 1)], "huge.jpg", { type: "image/jpeg" }),
		);
		expect(screen.getByRole("alert").textContent).toBe(
			"This photo is too large. Choose a smaller one.",
		);
		expect(view.uploads).toEqual([]);
		expect(view.changes).toEqual([]);
	}),
);

it.live("retries a failed upload with the same id and bytes", () =>
	Effect.gen(function* () {
		const view = mountInput({ failUploads: 1 });
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* pick(png());
		const alert = yield* Effect.promise(() => screen.findByRole("alert"));
		expect(alert.textContent).toBe("Couldn't upload a photo. Try again.");

		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		yield* Effect.promise(() => screen.findByRole("img", { name: "Photo 1 of 1" }));
		expect(screen.queryByRole("alert")).toBeNull();
		expect(view.uploads).toHaveLength(2);
		expect(view.uploads[1]).toEqual(view.uploads[0]);
		expect(view.thumbnails[1]).toBe(view.thumbnails[0]);
		expect(view.changes).toEqual([{ kind: "photos", ids: [view.uploads[0]?.id] }]);
		yield* Effect.promise(() => waitFor(() => expect(view.unsettled).toEqual([true, false])));
	}),
);

it.live("removes a failed upload from the answer and from this device", () =>
	Effect.gen(function* () {
		const view = mountInput({ failUploads: 1 });
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* pick(png());
		yield* Effect.promise(() => screen.findByRole("alert"));

		fireEvent.click(screen.getByRole("button", { name: "Remove photo 1" }));
		expect(screen.queryByRole("alert")).toBeNull();
		expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
		const id = view.uploads[0]?.id;
		expect(view.changes).toEqual([{ ids: [id], kind: "photos" }, undefined]);
		const left = yield* Effect.promise(() => stored(view)).pipe(
			Effect.repeat({ times: 20, until: (photos) => photos.length === 0 }),
		);
		expect(left).toEqual([]);
	}),
);

it.live("reports failed uploads as unsettled until they are removed or the input goes away", () =>
	Effect.gen(function* () {
		const view = mountInput({ failUploads: 3 });
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* pick(png());
		yield* Effect.promise(() => screen.findByRole("alert"));
		expect(view.unsettled).toEqual([true]);

		fireEvent.click(screen.getByRole("button", { name: "Remove photo 1" }));
		expect(view.unsettled).toEqual([true, false]);

		yield* pick(png());
		yield* Effect.promise(() => screen.findByRole("alert"));
		toggle();
		expect(view.unsettled).toEqual([true, false, true, false]);
	}),
);

it.live("keeps a photo waiting while offline and uploads it once the connection returns", () =>
	Effect.gen(function* () {
		const view = mountInput({ online: false });
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* pick(png());
		yield* Effect.promise(() =>
			screen.findByRole("img", { name: "This photo uploads when you're back online." }),
		);
		expect(
			screen.getByText("This photo uploads when you're back online.", { selector: "p" }),
		).toBeTruthy();
		expect(view.uploads).toEqual([]);
		const [queued] = yield* Effect.promise(() => stored(view));
		expect(queued.entryId).toBe("entry-1");
		expect(view.changes).toEqual([{ kind: "photos", ids: [queued.id] }]);
		yield* Effect.promise(() => waitFor(() => expect(view.unsettled).toEqual([true, false])));

		view.network.online = true;
		window.dispatchEvent(new Event("online"));
		yield* Effect.promise(() => screen.findByRole("img", { name: "Photo 1 of 1" }));
		expect(view.uploads.map((upload) => upload.id)).toEqual([queued.id]);
		expect(yield* Effect.promise(() => stored(view))).toEqual([]);
	}),
);

it.live("resumes a waiting photo when the input opens again, uploading it once", () =>
	Effect.gen(function* () {
		const view = mountInput({ online: false });
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* pick(png());
		yield* Effect.promise(() =>
			screen.findByRole("img", { name: "This photo uploads when you're back online." }),
		);
		toggle();
		view.network.online = true;
		toggle();
		yield* Effect.promise(() => screen.findByRole("img", { name: "Photo 1 of 1" }));
		expect(view.uploads).toHaveLength(1);
		expect(view.changes).toHaveLength(1);
	}),
);

it.live("keeps a failed photo failed after reopening until it is retried", () =>
	Effect.gen(function* () {
		const view = mountInput({ failUploads: 1 });
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* pick(png());
		yield* Effect.promise(() => screen.findByRole("alert"));
		toggle();
		toggle();
		yield* Effect.promise(() => screen.findByRole("button", { name: "Try again" }));
		expect(view.uploads).toHaveLength(1);

		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		yield* Effect.promise(() => screen.findByRole("img", { name: "Photo 1 of 1" }));
		expect(view.uploads).toHaveLength(2);
	}),
);

it.live("removes saved photos and clears the answer after the last one", () =>
	Effect.gen(function* () {
		const view = mountInput({ value: { kind: "photos", ids: ["a", "b"] } });
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* Effect.promise(() => screen.findByRole("img", { name: "Photo 2 of 2" }));

		fireEvent.click(screen.getByRole("button", { name: "Remove photo 1" }));
		fireEvent.click(screen.getByRole("button", { name: "Remove photo 1" }));
		expect(view.changes).toEqual([{ ids: ["b"], kind: "photos" }, undefined]);
	}),
);

it.live("stops offering more photos at the limit", () =>
	Effect.gen(function* () {
		const ids = Array.from({ length: 8 }, (_, index) => `photo-${index}`);
		const view = mountInput({ value: { ids, kind: "photos" } });
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* Effect.promise(() => screen.findByRole("img", { name: "Photo 8 of 8" }));

		expect(screen.queryByRole("button", { name: "Add photo" })).toBeNull();
	}),
);

it.live("shows placeholders without loading private photos while disabled", () =>
	Effect.gen(function* () {
		const view = mountInput({ disabled: true, value: { ids: ["a"], kind: "photos" } });
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		const placeholder = yield* Effect.promise(() =>
			screen.findByRole("img", { name: "Photo 1 of 1" }),
		);

		expect(placeholder.tagName).not.toBe("IMG");
		expect(screen.queryByRole("button", { name: "Remove photo 1" })).toBeNull();
		expect(screen.getByRole("button", { name: "Add photo" }).hasAttribute("disabled")).toBe(true);
		expect(view.reads).toEqual([]);
	}),
);
