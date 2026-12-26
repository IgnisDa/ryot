import { expect } from "bun:test";

import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { makeAuthenticatedApiStub } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { type FileDownloadRequest, FileDownloads } from "#/modules/downloads/file";
import { EdgeContext } from "#/modules/shell/authenticated-shell-context";

import { PhotoGallery } from "./photo-gallery";
import { PhotoImages } from "./photo-service";

const edge = { compact: false, intent: "none", owner: "kernel" } as const;

const mountGallery = (failures: ReadonlySet<string> = new Set()) => {
	const reads: string[] = [];
	const copied: Blob[] = [];
	const downloads: FileDownloadRequest[] = [];
	const copy = new Blob(["clean"], { type: "image/jpeg" });
	const view = mountHostedTestScreen(
		<EdgeContext.Provider value={edge}>
			<PhotoGallery ids={["a", "b"]} />
		</EdgeContext.Provider>,
		{
			query: () => Effect.succeed({ data: {} }),
			layer: Layer.mergeAll(
				makeAuthenticatedApiStub({
					applications: {
						photo: (_scope, request) =>
							Effect.suspend(() => {
								const read = `${request.query.id}:${request.query.size}`;
								reads.push(read);
								return failures.has(read) && reads.filter((item) => item === read).length === 1
									? Effect.fail(new AuthenticatedApiError({ cause: "Connection lost" }))
									: Effect.succeed({ data: "b3JpZ2luYWw=", mime: "image/jpeg" as const });
							}),
					},
				}),
				Layer.succeed(PhotoImages, {
					thumbnail: () => Effect.die("unused"),
					copy: (source) =>
						Effect.sync(() => {
							copied.push(source);
							return copy;
						}),
				}),
				Layer.succeed(FileDownloads, {
					download: (request) => Effect.sync(() => void downloads.push(request)),
				}),
			),
		},
	);
	return { ...view, copy, reads, copied, downloads };
};

it.live("opens originals one at a time and saves a re-encoded copy", () =>
	Effect.gen(function* () {
		const view = mountGallery();
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: "Photo 1 of 2" })),
		);
		const dialog = yield* Effect.promise(() =>
			screen.findByRole("dialog", { name: "Photo 1 of 2" }),
		);
		yield* Effect.promise(() => within(dialog).findByRole("img", { name: "Photo 1 of 2" }));
		expect(view.reads).toEqual(["a:thumbnail", "b:thumbnail", "a:original"]);

		fireEvent.click(within(dialog).getByRole("button", { name: "Save a copy" }));
		yield* Effect.promise(() =>
			waitFor(() => expect(view.downloads).toEqual([{ source: view.copy, fileName: "Photo.jpg" }])),
		);
		expect(view.copied).toHaveLength(1);
		const source = view.copied[0];
		expect(source.type).toBe("image/jpeg");
		expect(yield* Effect.promise(() => source.text())).toBe("original");

		expect(
			within(dialog).getByRole("button", { name: "Previous photo" }).hasAttribute("disabled"),
		).toBe(true);
		fireEvent.click(within(dialog).getByRole("button", { name: "Next photo" }));
		yield* Effect.promise(() => screen.findByRole("dialog", { name: "Photo 2 of 2" }));
		expect(view.reads.at(-1)).toBe("b:original");
	}),
);

it.live("offers to try again when a thumbnail or original fails to load", () =>
	Effect.gen(function* () {
		const view = mountGallery(new Set(["b:original", "a:thumbnail"]));
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		const tile = yield* Effect.promise(() => screen.findByRole("group", { name: "Photo 1 of 2" }));
		fireEvent.click(within(tile).getByRole("button", { name: "Try again" }));
		yield* Effect.promise(() => screen.findByRole("button", { name: "Photo 1 of 2" }));

		fireEvent.click(screen.getByRole("button", { name: "Photo 2 of 2" }));
		const dialog = yield* Effect.promise(() =>
			screen.findByRole("dialog", { name: "Photo 2 of 2" }),
		);
		const alert = yield* Effect.promise(() => within(dialog).findByRole("alert"));
		expect(alert.textContent).toContain("Couldn't load this photo. Try again.");
		fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
		yield* Effect.promise(() => within(dialog).findByRole("img", { name: "Photo 2 of 2" }));
	}),
);
