import { sortBy } from "@ryot-io/ts-utils/lodash";
import { Effect } from "effect";

import { listImportedEntityNames, pollUntil } from "~/fixtures/kernel";
import { createBrowserIntegrationUser } from "~/fixtures/kernel/browser-integrations";
import {
	allowIntegration,
	openConnectedExtension,
	openPopup,
	playVideo,
	startVideoWebsites,
} from "~/support/browser-extension";
import { expect, it } from "~/support/effect-test";

it.live("records what a person allows, cut down to what each integration asked for", () =>
	Effect.gen(function* () {
		const user = yield* createBrowserIntegrationUser(["playback", "activity"]);
		const at = yield* startVideoWebsites;
		const { setup, browser } = yield* openConnectedExtension(user);

		const page = yield* browser.newPage;
		yield* page.goto(at("films", "/too-early?title=Early"));
		yield* Effect.sleep("2 seconds");
		yield* page.goto("about:blank");

		yield* allowIntegration(setup, "Browser playback");
		yield* allowIntegration(setup, "Browser activity");

		yield* page.goto(at("films", "/watch?title=Moonrise#details"));
		yield* page.bringToFront;
		yield* playVideo(page);
		yield* Effect.sleep("7 seconds");
		const popup = yield* openPopup(browser, page);
		yield* popup.getByText("Recording “Moonrise”").waitFor();
		yield* popup.close;
		yield* page.goto("about:blank");

		const names = yield* pollUntil(
			"the video and the visit to be recorded",
			listImportedEntityNames(user.client, "web-page").pipe(
				Effect.map((recorded) => (recorded.length >= 2 ? recorded : null)),
			),
		);
		expect(sortBy(names)).toEqual([at("films", "/watch"), at("films", "/watch?title=Moonrise")]);
	}),
);
