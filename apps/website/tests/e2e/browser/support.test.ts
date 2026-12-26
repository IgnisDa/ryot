import { expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { Effect } from "effect";

import { contactEmail } from "../../../app/lib/general";
import { fromPromise } from "../../../app/server/effect.server";
import { openWebsiteBrowser } from "../support/browser";
import { readLoginCode, startWebsite } from "../support/harness";
import { websiteTest } from "../support/test";

const adminToken = "support-e2e-admin-token";

websiteTest((test) => {
	test.effect(
		"carries a ticket between the customer and the admin with email notifications",
		() =>
			Effect.gen(function* () {
				const website = yield* startWebsite({
					instance: { adminToken, origin: "http://127.0.0.1:1" },
				});
				const page = yield* openWebsiteBrowser();
				const email = "ticket@ryot.test";
				const subject = "Jellyfin will not connect";

				yield* fromPromise(() => page.goto(website.origin));
				yield* fromPromise(() =>
					page.locator("#contact").getByRole("link", { name: "Open a support ticket" }).click(),
				);
				yield* fromPromise(() => page.waitForURL("**/?redirectTo=%2Fsupport#start-here"));
				const registration = page.locator("#start-here");
				yield* fromPromise(() =>
					registration.getByRole("heading", { name: "Sign in to continue" }).waitFor(),
				);
				yield* fromPromise(() => registration.getByLabel("Email", { exact: true }).fill(email));
				yield* fromPromise(() =>
					registration.getByRole("button", { name: "Email me a sign-in code" }).click(),
				);
				const code = yield* readLoginCode(website.inbox, email);
				yield* fromPromise(() => registration.locator("input[name=otpCode]").fill(code));
				yield* fromPromise(() => registration.getByRole("button", { name: "Verify code" }).click());
				yield* fromPromise(() => page.waitForURL("**/support"));
				yield* fromPromise(() => page.getByRole("link", { name: "Your account" }).waitFor());

				yield* fromPromise(() => page.getByLabel("Product").selectOption("self_hosted"));
				yield* fromPromise(() => page.getByLabel("Subject").fill(subject));
				yield* fromPromise(() => page.getByLabel("Message").fill("It times out.\n\nLogs below."));
				yield* fromPromise(() => page.getByRole("button", { name: "Send ticket" }).click());
				yield* fromPromise(() => page.waitForURL(/\/support\/\d+$/));
				const ticketNumber = new URL(page.url()).pathname.split("/").at(-1) ?? "";

				const opened = yield* website.inbox.findMessage(
					contactEmail,
					`New ticket #${ticketNumber}`,
				);
				expect(opened.text).not.toContain("It times out.");
				expect(opened.text).not.toContain(subject);
				expect(opened.cc).toBeUndefined();
				const adminUrl = `${website.origin}/admin/tickets/${ticketNumber}`;
				expect(opened.text).toContain(adminUrl);

				yield* fromPromise(() => page.goto(adminUrl));
				yield* fromPromise(() => page.waitForURL("**/admin?redirectTo=*"));
				yield* fromPromise(() => page.getByLabel("Admin access token").fill("wrong-token"));
				yield* fromPromise(() => page.getByRole("button", { name: "Continue" }).click());
				yield* fromPromise(() => page.getByText("Invalid admin access token.").waitFor());
				yield* fromPromise(() => page.getByLabel("Admin access token").fill(adminToken));
				yield* fromPromise(() => page.getByRole("button", { name: "Continue" }).click());
				yield* fromPromise(() => page.waitForURL(adminUrl));
				yield* fromPromise(() => page.getByText("Needs reply").first().waitFor());
				yield* fromPromise(() => page.getByLabel("Reply").fill("Could you share the logs?"));
				yield* fromPromise(() => page.getByRole("button", { name: "Send reply" }).click());
				yield* fromPromise(() => page.getByText("Awaiting customer").first().waitFor());

				const replied = yield* website.inbox.findMessage(
					email,
					`New reply on ticket #${ticketNumber}`,
				);
				expect(replied.text).not.toContain("Could you share the logs?");
				expect(replied.text).toContain(`${website.origin}/support/${ticketNumber}`);

				yield* fromPromise(() => page.goto(`${website.origin}/support/${ticketNumber}`));
				yield* fromPromise(() => page.getByText("Could you share the logs?").waitFor());
				yield* fromPromise(() => page.getByText("Awaiting your reply").first().waitFor());
				yield* fromPromise(() => page.getByRole("button", { name: "Close ticket" }).click());
				yield* fromPromise(() => page.getByRole("button", { name: "Reopen ticket" }).waitFor());
			}),
		testTimeout,
	);
});
