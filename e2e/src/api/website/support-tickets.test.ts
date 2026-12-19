import { randomUuid } from "@ryot-io/testing/random";
import { webRequest } from "@ryot-io/testing/web-request";
import { signInThroughWebsite, startWebsite } from "@ryot-io/website/test-harness";
import { Effect } from "effect";

import { assert, expect, it } from "~/support/effect-test";
import { getAdminAccessToken, getFrontendUrl } from "~/support/harness-target";

it.live("lets the instance admin token answer a customer's support ticket", () =>
	Effect.gen(function* () {
		const website = yield* startWebsite({
			instance: { origin: getFrontendUrl(), adminToken: getAdminAccessToken() },
		});
		const post = (path: string, fields: Record<string, string>, cookie = "") =>
			webRequest(new URL(path, website.origin), {
				method: "POST",
				redirect: "manual",
				headers: { Cookie: cookie },
				body: new URLSearchParams(fields),
			});
		const email = `support-${yield* randomUuid}@ryot.test`;
		const customer = yield* signInThroughWebsite(website, email);

		const opened = yield* post(
			"/support?index",
			{ productType: "general", subject: "Sync stopped", body: "Plays stopped syncing." },
			customer,
		);
		expect(opened.status).toBe(302);
		const ticketPath = opened.headers.get("Location")?.replace("/support/", "/admin/tickets/");
		assert(ticketPath, "Expected the new ticket's location");

		const rejected = yield* post("/admin?index&intent=login", { token: "not-the-instance-token" });
		expect(rejected.status).toBe(401);
		const login = yield* post("/admin?index&intent=login", {
			redirectTo: ticketPath,
			token: getAdminAccessToken(),
		});
		expect(login.status).toBe(302);
		expect(login.headers.get("Location")).toBe(ticketPath);
		const admin = login.headers.getSetCookie()[0]?.split(";")[0];
		assert(admin, "Expected an admin session cookie");

		const replied = yield* post(
			`${ticketPath}?intent=reply`,
			{ body: "Please share the logs." },
			admin,
		);
		expect(replied.status).toBe(302);
		const ticketNumber = ticketPath.split("/").at(-1);
		const message = yield* website.inbox.findMessage(email, `New reply on ticket #${ticketNumber}`);
		expect(message.text).not.toContain("Please share the logs.");
		expect(message.text).toContain(`${website.origin}/support/${ticketNumber}`);
	}),
);
