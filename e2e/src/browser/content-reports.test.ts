import { CONTENT_RESTRICTION_HEADER } from "@ryot-io/contract/oauth";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createAuthenticatedClient } from "~/fixtures/kernel";
import { seedGlobalMovieWithCollection } from "~/fixtures/plugins/media";
import { mediaPluginFrame } from "~/fixtures/plugins/media/frame";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { getAdminAccessToken, getFrontendUrl } from "~/support/harness-target";

it.live("reports and hides a shared title until the administrator hides it for everyone", () =>
	Effect.gen(function* () {
		const suffix = yield* randomUuid;
		const movieName = `Reported Tracer ${suffix}`;
		const reporter = yield* createAuthenticatedClient();
		const neighbour = yield* createAuthenticatedClient();
		const seeded = yield* seedGlobalMovieWithCollection(reporter.client, {
			movieName,
			movieProperties: { sexualContent: true },
			siblingName: `Reported Sibling ${suffix}`,
			collectionName: `Reported Collection ${suffix}`,
		});
		const movieUrl = `${getFrontendUrl()}/e/${seeded.movie.id}`;
		const browser = yield* Playwright.Browser;

		const page = yield* browser.newPage({ viewport: { width: 1280, height: 900 } });
		yield* signInThroughHostedOAuth(page, reporter.email, reporter.password);
		yield* page.goto(movieUrl);
		const media = mediaPluginFrame(page).contentFrame();
		yield* media
			.getByRole("heading", { level: 1, exact: true, name: movieName })
			.waitFor({ state: "visible", timeout: 150_000 });
		yield* media.getByRole("button", { exact: true, name: "More actions" }).click();
		yield* media.getByRole("menuitem", { exact: true, name: "Report or hide…" }).click();

		const dialog = page.getByRole("dialog", { name: "Report or hide title" });
		yield* dialog.getByText(movieName, { exact: true }).waitFor({ state: "visible" });
		yield* dialog.getByRole("switch", { name: "Report to your server administrator" }).click();
		yield* dialog.getByRole("radio", { name: "Sexual content" }).click();
		yield* dialog.getByLabel("Details").fill(`Explicit poster ${suffix}`);
		yield* dialog
			.getByText(/Your server administrator receives this title/)
			.waitFor({ state: "visible" });
		yield* dialog.getByRole("button", { exact: true, name: "Hide and report" }).click();
		const sent = page.getByRole("dialog", { name: "Report sent" });
		yield* sent.getByRole("button", { exact: true, name: "Done" }).click();
		yield* page.waitForURL((url) => !url.pathname.startsWith("/e/"));

		yield* page.goto(movieUrl);
		yield* page.getByRole("heading", { level: 1, name: "Item not found" }).waitFor();

		yield* page.goto(`${getFrontendUrl()}/settings/hidden-titles`);
		yield* page.getByText(movieName, { exact: true }).waitFor({ state: "visible" });
		const store = yield* browser.newContext({
			viewport: { width: 390, height: 844 },
			extraHTTPHeaders: { [CONTENT_RESTRICTION_HEADER]: "restricted" },
		});
		const mobile = yield* store.newPage;
		yield* signInThroughHostedOAuth(mobile, reporter.email, reporter.password);
		yield* mobile.goto(getFrontendUrl() + "/settings/hidden-titles");
		yield* mobile.getByText("Restricted title", { exact: true }).waitFor();
		expect(yield* mobile.getByText(movieName).count).toBe(0);
		yield* page.getByRole("button", { name: `Show ${movieName} again` }).click();
		yield* page.getByText("No hidden titles", { exact: true }).waitFor({ state: "visible" });
		yield* page.goto(movieUrl);
		yield* media
			.getByRole("heading", { level: 1, exact: true, name: movieName })
			.waitFor({ state: "visible", timeout: 150_000 });

		const admin = yield* browser.newPage({ viewport: { width: 1280, height: 900 } });
		yield* admin.goto(`${getFrontendUrl()}/instance-admin/users`);
		yield* admin.getByLabel("Admin access token").fill(getAdminAccessToken());
		yield* admin.getByRole("button", { exact: true, name: "Unlock" }).click();
		const sidebar = admin.getByTestId("instance-admin-sidebar");
		yield* sidebar.getByRole("link", { name: "Reports" }).click();
		yield* admin.getByRole("heading", { level: 1, name: "Reports" }).waitFor();
		yield* mobile.goto(getFrontendUrl() + "/instance-admin/reports");
		yield* mobile.getByLabel("Admin access token").fill(getAdminAccessToken());
		yield* mobile.getByRole("button", { exact: true, name: "Unlock" }).click();
		yield* mobile.getByText("Restricted title", { exact: true }).first().waitFor();
		expect(yield* mobile.getByText(movieName).count).toBe(0);
		expect(yield* mobile.getByText("Explicit poster " + suffix).count).toBe(0);
		const report = admin.getByRole("listitem").filter({ hasText: movieName });
		yield* report.getByText("Sexual content", { exact: true }).waitFor({ state: "visible" });
		yield* report.getByText(`Explicit poster ${suffix}`, { exact: true }).waitFor();
		yield* report.getByText(new RegExp(`\\(${reporter.email}\\)`)).waitFor();
		yield* report.getByRole("button", { exact: true, name: "Hide for everyone" }).click();
		yield* report.getByText("Resolved", { exact: true }).waitFor({ state: "visible" });

		const other = yield* browser.newPage({ viewport: { width: 390, height: 844 } });
		yield* signInThroughHostedOAuth(other, neighbour.email, neighbour.password);
		yield* other.goto(movieUrl);
		yield* other.getByRole("heading", { level: 1, name: "Item not found" }).waitFor();
		yield* page.goto(movieUrl);
		yield* page.getByRole("heading", { level: 1, name: "Item not found" }).waitFor();
	}).pipe(PlaywrightSpawner.withBrowser),
);
