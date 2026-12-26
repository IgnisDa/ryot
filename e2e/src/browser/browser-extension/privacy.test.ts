import { sortBy } from "@ryot-io/ts-utils/lodash";
import { Effect } from "effect";

import { listImportedEntityNames, pollUntil } from "~/fixtures/kernel";
import { createBrowserIntegrationUser } from "~/fixtures/kernel/browser-integrations";
import {
	allowIntegration,
	openConnectedExtension,
	openPopup,
	playVideo,
	popupRow,
	startVideoWebsites,
	stopAllowingIntegration,
} from "~/support/browser-extension";
import { expect, it } from "~/support/effect-test";

it.live("records nothing a person excluded, paused or stopped allowing", () =>
	Effect.gen(function* () {
		const user = yield* createBrowserIntegrationUser(["playback", "activity"]);
		const at = yield* startVideoWebsites;
		const { setup, browser } = yield* openConnectedExtension(user);
		yield* allowIntegration(setup, "Browser playback");
		yield* allowIntegration(setup, "Browser activity");
		const page = yield* browser.newPage;
		const watch = Effect.fnUntraced(function* (address: string) {
			yield* page.goto(address);
			yield* page.bringToFront;
			yield* playVideo(page);
			yield* Effect.sleep("7 seconds");
			yield* page.goto("about:blank");
		});

		yield* page.goto(at("private", "/excluded?title=Excluded"));
		const excluding = yield* openPopup(browser, page);
		const playback = popupRow(excluding, "Browser playback");
		yield* playback.getByRole("button", { name: "Exclude site" }).click();
		yield* playback.getByText("This site is excluded").waitFor();
		yield* excluding.close;
		yield* page.goto("about:blank");
		yield* watch(at("private", "/excluded?title=Excluded"));
		yield* watch(at("videos.private", "/excluded?title=Excluded"));

		const pausing = yield* openPopup(browser, page);
		const pause = pausing.getByRole("switch", { name: "Pause in this browser" });
		yield* pause.click();
		yield* watch(at("public", "/paused?title=Paused"));
		yield* pause.click();
		yield* pausing.close;
		yield* watch(at("public", "/kept?title=Kept"));

		yield* stopAllowingIntegration(setup, "Browser playback");
		yield* watch(at("public", "/stopped?title=Stopped"));

		const names = yield* pollUntil(
			"the last visit to be recorded",
			listImportedEntityNames(user.client, "web-page").pipe(
				Effect.map((recorded) => (recorded.includes(at("public", "/stopped")) ? recorded : null)),
			),
		);
		expect(sortBy(names)).toEqual(
			sortBy([
				at("private", "/excluded"),
				at("videos.private", "/excluded"),
				at("public", "/kept"),
				at("public", "/kept?title=Kept"),
				at("public", "/stopped"),
			]),
		);
	}),
);
