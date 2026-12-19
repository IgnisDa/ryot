import { expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { makeReleaseNotesApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";

import { WhatsNew } from "./whats-new";

it.live(
	"lists unseen releases newest first and records the newest one when closed",
	() =>
		Effect.gen(function* () {
			const seen: string[] = [];
			const view = mountHostedTestScreen(<WhatsNew />, {
				query: () => Effect.die("unused"),
				layer: makeReleaseNotesApi({
					markSeen: (_scope, request) => Effect.sync(() => void seen.push(request.payload.version)),
					unseen: () =>
						Effect.succeed({
							releases: [
								{
									intro: "",
									version: "11.1.0",
									date: "2027-01-10",
									sections: [
										{ section: "feature", entries: ["You can now share collections."] },
										{ section: "fix", entries: ["Imports finish on slow servers."] },
									],
								},
								{
									sections: [],
									version: "11.0.0",
									date: "2026-12-20",
									intro: "Ryot v11 is a rewrite.",
								},
							],
						}),
				}),
			});
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			const dialog = yield* Effect.promise(() =>
				screen.findByRole("dialog", { name: "What's new" }),
			);
			expect(
				within(dialog)
					.getAllByRole("heading", { level: 3 })
					.map((heading) => heading.textContent),
			).toEqual(["Version 11.1.0", "Version 11.0.0"]);
			expect(within(dialog).getByRole("heading", { name: "New" })).toBeTruthy();
			expect(within(dialog).getByText("Imports finish on slow servers.")).toBeTruthy();
			expect(within(dialog).getByText("Ryot v11 is a rewrite.")).toBeTruthy();
			fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
			yield* Effect.promise(() => waitFor(() => expect(seen).toEqual(["11.1.0"])));
			expect(screen.queryByRole("dialog", { name: "What's new" })).toBeNull();
		}),
	testTimeout,
);

it.live(
	"shows nothing when every release has been seen",
	() =>
		Effect.gen(function* () {
			let requested = false;
			const view = mountHostedTestScreen(<WhatsNew />, {
				query: () => Effect.die("unused"),
				layer: makeReleaseNotesApi({
					unseen: () =>
						Effect.sync(() => {
							requested = true;
							return { releases: [] };
						}),
				}),
			});
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			yield* Effect.promise(() => waitFor(() => expect(requested).toBe(true)));
			expect(screen.queryByRole("dialog")).toBeNull();
		}),
	testTimeout,
);
