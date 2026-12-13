import { expect } from "bun:test";

import type { TrackerPhotos } from "@ryot-io/contract/modules/applications/trackers";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";
import { useState } from "react";

import { AuthenticatedApiError } from "#/api/authenticated";
import { makeApplicationsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";

import { PhotoInput } from "./photo-input";
import { PhotoImages } from "./photo-service";

type Upload = { readonly id: string; readonly mime: string; readonly original: string };

const failure = () => new AuthenticatedApiError({ cause: "Connection lost" });

const mountInput = (
	options: {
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
	function Harness() {
		const [value, setValue] = useState(options.value);
		const [shown, setShown] = useState(true);
		return (
			<>
				<button type="button" onClick={() => setShown(false)}>
					Hide
				</button>
				{shown ? (
					<PhotoInput
						value={value}
						disabled={options.disabled ?? false}
						onUnsettledChange={(next) => unsettled.push(next)}
						onChange={(next) => {
							changes.push(next);
							setValue(next);
						}}
					/>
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
							: Effect.succeed({ id: `saved-${uploads.length}` });
					}),
			}),
			Layer.succeed(PhotoImages, {
				copy: () => Effect.die("unused"),
				thumbnail: () => Effect.succeed(new Blob(["thumb"], { type: "image/jpeg" })),
			}),
		),
	});
	return { ...view, reads, uploads, changes, unsettled, thumbnails };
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

it.live("uploads the original and a canvas thumbnail as raw base64 and adds the saved photo", () =>
	Effect.gen(function* () {
		const view = mountInput();
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* pick(png());
		yield* Effect.promise(() => screen.findByRole("img", { name: "Photo 1 of 1" }));

		expect(view.uploads.map((upload) => [upload.mime, upload.original])).toEqual([
			["image/png", "YWJj"],
		]);
		expect(view.uploads[0]?.id).toMatch(/^[0-9a-f-]{36}$/);
		expect(view.thumbnails).toEqual(["dGh1bWI="]);
		expect(view.changes).toEqual([{ kind: "photos", ids: ["saved-1"] }]);
		expect(view.reads).toEqual(["saved-1:thumbnail"]);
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

it.live("retries a failed upload", () =>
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
		expect(view.changes).toEqual([{ kind: "photos", ids: ["saved-2"] }]);
		yield* Effect.promise(() => waitFor(() => expect(view.unsettled).toEqual([true, false])));
	}),
);

it.live("removes a failed upload without changing the answer", () =>
	Effect.gen(function* () {
		const view = mountInput({ failUploads: 1 });
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* pick(png());
		yield* Effect.promise(() => screen.findByRole("alert"));

		fireEvent.click(screen.getByRole("button", { name: "Remove photo 1" }));
		expect(screen.queryByRole("alert")).toBeNull();
		expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
		expect(view.changes).toEqual([]);
	}),
);

it.live("reports failed uploads as unsettled until they are removed or the input goes away", () =>
	Effect.gen(function* () {
		const view = mountInput({ failUploads: 2 });
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		yield* pick(png());
		yield* Effect.promise(() => screen.findByRole("alert"));
		expect(view.unsettled).toEqual([true]);

		fireEvent.click(screen.getByRole("button", { name: "Remove photo 1" }));
		expect(view.unsettled).toEqual([true, false]);

		yield* pick(png());
		yield* Effect.promise(() => screen.findByRole("alert"));
		fireEvent.click(screen.getByRole("button", { name: "Hide" }));
		expect(view.unsettled).toEqual([true, false, true, false]);
		expect(view.changes).toEqual([]);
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
