import { expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { webRequest } from "@ryot-io/testing/web-request";
import { Effect } from "effect";

import { signInThroughWebsite, startWebsite } from "../support/harness";
import { websiteTest } from "../support/test";

websiteTest((test) => {
	test.effect(
		"keeps tickets private and limits each customer to three open tickets",
		() =>
			Effect.gen(function* () {
				const website = yield* startWebsite();
				const owner = yield* signInThroughWebsite(website, "owner@ryot.test");
				const stranger = yield* signInThroughWebsite(website, "stranger@ryot.test");
				const post = (path: string, cookie: string, fields: Record<string, string>) =>
					webRequest(new URL(path, website.origin), {
						method: "POST",
						redirect: "manual",
						headers: { Cookie: cookie },
						body: new URLSearchParams(fields),
					});
				const openTicket = (subject: string) =>
					post("/support?index", owner, {
						subject,
						productType: "cloud",
						body: `About ${subject}`,
					});

				const created = yield* openTicket("First");
				expect(created.status).toBe(302);
				const ticketPath = created.headers.get("Location") ?? "";
				expect(ticketPath).toMatch(/^\/support\/\d+$/);

				const ownView = yield* webRequest(new URL(ticketPath, website.origin), {
					headers: { Cookie: owner },
				});
				expect(ownView.status).toBe(200);
				const strangerView = yield* webRequest(new URL(ticketPath, website.origin), {
					headers: { Cookie: stranger },
				});
				expect(strangerView.status).toBe(404);
				const strangerReply = yield* post(`${ticketPath}?intent=reply`, stranger, { body: "Hi" });
				expect(strangerReply.status).toBe(404);

				const adminPath = ticketPath.replace("/support/", "/admin/tickets/");
				const forgedAdmin = yield* webRequest(new URL(adminPath, website.origin), {
					redirect: "manual",
					headers: { Cookie: "WebsiteAdmin=eyJpc3N1ZWRBdCI6MX0%3D" },
				});
				expect(forgedAdmin.status).toBe(302);
				expect(forgedAdmin.headers.get("Location")).toBe(
					`/admin?redirectTo=${encodeURIComponent(adminPath)}`,
				);
				const wrongToken = yield* post("/admin?index&intent=login", "", { token: "wrong" });
				expect(wrongToken.status).toBe(401);

				expect((yield* openTicket("Second")).status).toBe(302);
				expect((yield* openTicket("Third")).status).toBe(302);
				const overLimit = yield* openTicket("Fourth");
				expect(overLimit.status).toBe(400);
				expect(yield* Effect.promise(() => overLimit.text())).toContain("at most 3 open tickets");

				const closed = yield* post(`${ticketPath}?intent=close`, owner, {});
				expect(closed.status).toBe(302);
				expect((yield* openTicket("Fourth")).status).toBe(302);
				const reopened = yield* post(`${ticketPath}?intent=reopen`, owner, {});
				expect(reopened.status).toBe(400);
				const blank = yield* post(`${ticketPath}?intent=reply`, owner, { body: "   " });
				expect(blank.status).toBe(400);
				yield* website.expireClosedTickets;
				yield* website.restart;
				expect(
					(yield* webRequest(new URL(ticketPath, website.origin), { headers: { Cookie: owner } }))
						.status,
				).toBe(404);
				const list = yield* webRequest(new URL("/support", website.origin), {
					headers: { Cookie: owner },
				});
				expect(yield* Effect.promise(() => list.text())).toContain("Second");
			}),
		testTimeout,
	);
});
