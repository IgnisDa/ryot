import { expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { screen } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { makeReleaseNotesApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";

import { ReleaseHistory } from "./history";

it.live(
	"lists every release, including ones the user has seen",
	() =>
		Effect.gen(function* () {
			const view = mountHostedTestScreen(<ReleaseHistory />, {
				query: () => Effect.die("unused"),
				layer: makeReleaseNotesApi({
					list: () =>
						Effect.succeed({
							releases: [
								{
									intro: "",
									version: "11.1.0",
									date: "2027-01-10",
									sections: [{ section: "fix", entries: ["Imports finish on slow servers."] }],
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
			yield* Effect.promise(() => screen.findByRole("heading", { name: "Version 11.1.0" }));
			expect(screen.getByRole("heading", { name: "Version 11.0.0" })).toBeTruthy();
			expect(screen.getByText("Imports finish on slow servers.")).toBeTruthy();
		}),
	testTimeout,
);

it.live(
	"says so when the server has no release notes",
	() =>
		Effect.gen(function* () {
			const view = mountHostedTestScreen(<ReleaseHistory />, {
				query: () => Effect.die("unused"),
				layer: makeReleaseNotesApi({ list: () => Effect.succeed({ releases: [] }) }),
			});
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			expect(yield* Effect.promise(() => screen.findByText("No release notes yet"))).toBeTruthy();
		}),
	testTimeout,
);
