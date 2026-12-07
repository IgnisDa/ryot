import { testTimeout } from "@ryot-io/testing/test-timeout";
import { Effect } from "effect";

import { fromPromise } from "../../../app/server/effect.server";
import { openWebsiteBrowser } from "../support/browser";
import { startWebsite } from "../support/harness";
import { websiteTest } from "../support/test";

websiteTest((test) => {
	test.effect(
		"says the mobile apps are coming soon and hides the notice again",
		() =>
			Effect.gen(function* () {
				const website = yield* startWebsite();
				const page = yield* openWebsiteBrowser();
				const hosting = page.locator("#hosting");
				const status = hosting.getByRole("status");

				yield* fromPromise(() => page.goto(website.origin));
				yield* fromPromise(() => hosting.getByRole("button", { name: "App Store" }).click());
				yield* fromPromise(() => status.getByText("The iPhone app is coming soon.").waitFor());
				yield* fromPromise(() => hosting.getByRole("button", { name: "Google Play" }).click());
				const android = status.getByText("The Android app is coming soon.");
				yield* fromPromise(() => android.waitFor());
				yield* fromPromise(() => android.waitFor({ state: "detached" }));
			}),
		testTimeout,
	);
});
