import { afterEach, expect } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import {
	disposePluginBridges,
	mountPluginPage,
	routeLocation,
} from "@ryot-io/plugin-client-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor, within } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { act } from "react";

import { WorkoutEditorDraftSchema } from "../../shared/workout-editor-draft";
import { fitnessCatalogs, fitnessSavedViewPage } from "../../tests/client/test-text";
import { WorkoutMediaOverlay } from "./media";
import type { WorkoutMediaKind } from "./media-state";

afterEach(disposePluginBridges);

const choose = (button: HTMLElement, file: File) => {
	fireEvent.click(button);
	const input = document.body.querySelector<HTMLInputElement>("input[type=file]");
	if (input === null) {
		throw new Error("The file chooser did not open");
	}
	Object.defineProperty(input, "files", { value: { length: 1, item: () => file } });
	fireEvent.change(input);
};

it.live(
	"routes selected image and video files to the occurrence and keeps existing media after an upload failure",
	() =>
		Effect.gen(function* () {
			const draft = yield* Schema.decodeEffect(WorkoutEditorDraftSchema)({
				images: [],
				videos: [],
				supersets: [],
				name: "Workout",
				draftId: "draft-1",
				mode: { kind: "live" },
				displayEnergyUnit: "kcal",
				activeDurationIntent: "set",
				kind: "fitness-workout-editor",
				occurrences: [
					{
						sets: [],
						notes: [],
						videos: [],
						clientId: "first",
						isCollapsed: false,
						exerciseKind: "reps",
						exerciseId: "exercise-1",
						images: [{ type: "remote", url: "https://assets.test/keep.jpg" }],
					},
				],
			});
			const uploads: { readonly file: File; readonly kind: WorkoutMediaKind }[] = [];
			const page = mountPluginPage(
				() => (
					<WorkoutMediaOverlay
						canUpload
						draft={draft}
						disabled={false}
						uploading={false}
						onClose={() => undefined}
						onRemove={() => undefined}
						label={testText("first exercise")}
						target={{ kind: "occurrence", occurrenceId: "first" }}
						onUpload={(kind, file) =>
							Effect.sync(() => {
								uploads.push({ kind, file });
							}).pipe(
								Effect.flatMap(() =>
									kind === "images" ? Effect.fail("unavailable") : Effect.void,
								),
							)
						}
					/>
				),
				{
					catalogs: fitnessCatalogs,
					location: routeLocation("/media"),
					page: fitnessSavedViewPage({
						settings: {},
						savedViewId: "media-test",
						rendererName: "media-test",
						dataSources: { queries: {} },
					}),
				},
			);
			yield* Effect.promise(() =>
				waitFor(() =>
					expect(
						screen.getByRole("dialog", { name: "Attachments for first exercise" }),
					).toBeTruthy(),
				),
			);
			const panel = within(screen.getByRole("dialog", { name: "Attachments for first exercise" }));
			const image = new File(["image"], "form.jpg", { type: "image/jpeg" });
			act(() => choose(panel.getByRole("button", { name: "Add photo" }), image));
			yield* Effect.promise(() =>
				waitFor(() => expect(panel.getByText(/Couldn't upload the attachment/)).toBeTruthy()),
			);
			expect(uploads[0]).toEqual({ file: image, kind: "images" });
			expect(panel.getByRole("img", { name: "first exercise image 1" }).getAttribute("src")).toBe(
				"https://assets.test/keep.jpg",
			);
			const video = new File(["video"], "form.mp4", { type: "video/mp4" });
			act(() => choose(panel.getByRole("button", { name: "Add video" }), video));
			yield* Effect.promise(() =>
				waitFor(() => {
					expect(uploads).toHaveLength(2);
					expect(panel.queryByText(/Couldn't upload the attachment/)).toBeNull();
				}),
			);
			expect(uploads[1]).toEqual({ file: video, kind: "videos" });
			page.dispose();
		}),
	testTimeout,
);
